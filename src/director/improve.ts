/**
 * Repairs what the critique finds and a computer can put right: times and places of texts, and shots that
 * are too short. Every round changes, checks, and takes back what did not help. What the video says, what it
 * is for and which moments it has to show is never touched; that is left open for an agent or the creator.
 */
import { applyActions } from "../render/renderer.js";
import { normalizeScene, type NormalizedTimeline, type SceneConfigV2Input } from "../scene/schema.js";
import { approveScene, compareWithApproval, type ApprovalAllowance, type SceneApproval } from "./approved.js";
import { critiqueScene, type CritiqueIssue } from "./critique.js";

type Overlay = NonNullable<SceneConfigV2Input["overlays"]>[number];

export interface ImproveChange {
  /** The text or shot it changes. */
  target: string;
  because: string;
  change: string;
  kept: boolean;
  why: string;
}

export interface ImproveSceneOptions {
  scene: SceneConfigV2Input;
  /** Nothing outside `allow` may change from this version. */
  approval?: SceneApproval;
  allow?: ApprovalAllowance[];
  maxRounds?: number;
  /** Called after each round with the scene as it then is, to save it. */
  onRound?: (round: ImproveRound, scene: SceneConfigV2Input) => void | Promise<void>;
}

export interface ImproveRound {
  round: number;
  errors: number;
  warnings: number;
  changes: ImproveChange[];
}

export interface ImproveSceneResult {
  /** Whether no error is left. */
  ok: boolean;
  scene: SceneConfigV2Input;
  rounds: ImproveRound[];
  /** `clean`: nothing left. `needs_decision`: what is left is not for a computer. `round_limit`: there was more to try. */
  stopped: "clean" | "needs_decision" | "round_limit";
  /** What is left, for an agent or the creator. */
  open: CritiqueIssue[];
}

interface Remedy {
  change: string;
  apply: (scene: SceneConfigV2Input, timeline: NormalizedTimeline) => void;
}

const DEFAULT_ROUNDS = 5;
/** What may change at all, whatever the scene is. */
const TOUCHED: ApprovalAllowance[] = ["text_style", "timing", "sound"];
/** Longer than this for one shot is not a repair but another ad. */
const MOST_ADDED_SEC = 3;
/** As the critique counts it: above 4 words a second a text is too fast. */
const READ_WORDS_PER_SEC = 3.5;
/** How much later a recording may start to play in its shot, so that the phone faces the camera by then. */
const WAITS_SEC = [0.5, 1, 1.5];
const round = (value: number): number => Number(value.toFixed(3));

const overlayOf = (scene: SceneConfigV2Input, id: string): Overlay | undefined => scene.overlays?.find((overlay) => overlay.id === id);

/** Makes a shot longer; everything timed after it moves on. */
export function lengthenShot(scene: SceneConfigV2Input, timeline: NormalizedTimeline, shotId: string, addSec: number): void {
  const shot = scene.shots.find((candidate) => candidate.id === shotId)!;
  const resolved = timeline.shots.find((candidate) => candidate.id === shotId)!;
  const endSec = (resolved.outputStartFrame + resolved.frameCount) / timeline.fps;
  const nextSec = timeline.shots.find((candidate) => candidate.outputStartFrame > resolved.outputStartFrame)?.outputStartFrame;
  const cutSec = nextSec === undefined ? endSec : nextSec / timeline.fps;
  shot.durationSec = round(shot.durationSec + addSec);
  const slack = 0.5 / timeline.fps;
  for (const overlay of scene.overlays ?? []) {
    if (overlay.startSec !== undefined && overlay.startSec >= cutSec - slack) overlay.startSec = round(overlay.startSec + addSec);
    if (overlay.endSec !== undefined && overlay.endSec >= cutSec - slack) overlay.endSec = round(overlay.endSec + addSec);
  }
  for (const sound of scene.audio?.sfx ?? []) if (sound.startSec >= cutSec - slack) sound.startSec = round(sound.startSec + addSec);
}

/** Things to try for one finding, the likeliest first. None when it takes a decision. */
function remediesFor(issue: CritiqueIssue, scene: SceneConfigV2Input, timeline: NormalizedTimeline): Remedy[] {
  const { overlayId, shotId, fix } = issue;
  const resolved = timeline.overlays.find((overlay) => overlay.id === overlayId);
  const remedies: Remedy[] = [];
  if (fix?.addSec !== undefined && shotId !== undefined && fix.addSec <= MOST_ADDED_SEC) {
    const addSec = fix.addSec;
    remedies.push({ change: `shot "${shotId}" ${addSec} s longer`, apply: (next, at) => lengthenShot(next, at, shotId, addSec) });
  }
  if (issue.code === "MOMENT_HIDDEN" && /turned away/.test(issue.measuredValue + issue.message) && shotId !== undefined) {
    const shot = scene.shots.find((candidate) => candidate.id === shotId);
    if (shot?.screenSegment && !shot.action && !shot.devices) {
      const waited = shot.screenSegment.playAtSec ?? 0;
      for (const wait of WAITS_SEC) {
        remedies.push({
          change: `the recording waits ${round(waited + wait)} s in shot "${shotId}", which is ${wait} s longer`,
          apply: (next, at) => {
            next.shots.find((candidate) => candidate.id === shotId)!.screenSegment!.playAtSec = round(waited + wait);
            lengthenShot(next, at, shotId, wait);
          },
        });
      }
    }
  }
  if (fix?.stopEarlier) {
    const { shotId: earlier, endSec } = fix.stopEarlier;
    const segment = scene.shots.find((candidate) => candidate.id === earlier)?.screenSegment;
    if (segment && endSec > (segment.startSec ?? 0) + 0.02 && endSec < (segment.endSec ?? Infinity)) {
      remedies.push({ change: `shot "${earlier}" holds the recording from ${endSec} s on`, apply: (next) => void (next.shots.find((candidate) => candidate.id === earlier)!.screenSegment!.endSec = endSec) });
    }
  }
  if (fix?.playFromSec !== undefined && shotId !== undefined) {
    const from = fix.playFromSec;
    const shot = scene.shots.find((candidate) => candidate.id === shotId);
    const { startSec = 0, endSec = Infinity } = shot?.screenSegment ?? {};
    if (shot?.screenSegment && !shot.action && !shot.devices && from > startSec && from < endSec) {
      remedies.push({ change: `shot "${shotId}" plays the recording from ${from} s`, apply: (next) => void (next.shots.find((candidate) => candidate.id === shotId)!.screenSegment!.startSec = from) });
    }
  }
  if (!overlayId || !resolved || !overlayOf(scene, overlayId)) return remedies;
  const set = (change: string, values: Partial<Overlay>): Remedy => ({ change: `"${overlayId}": ${change}`, apply: (next) => void Object.assign(overlayOf(next, overlayId)!, values) });
  const place = timeline.shots.find((shot) => shot.id === shotId);
  if (fix?.startSec !== undefined && place) {
    // Starting later must leave time to read; what is missing is added to the shot.
    const { startSec } = fix;
    const readSec = Math.max(1, (resolved.text ?? "").split(/\s+/).filter(Boolean).length / READ_WORDS_PER_SEC);
    const addSec = round(Math.max(0, Math.ceil((readSec - (resolved.endSec - startSec)) * 10 - 1e-6) / 10));
    if (addSec > 0 && addSec <= MOST_ADDED_SEC) {
      remedies.push({
        change: `"${overlayId}": starts at ${startSec} s, and shot "${place.id}" ${addSec} s longer`,
        apply: (next, at) => {
          const now = at.overlays.find((overlay) => overlay.id === overlayId)!;
          Object.assign(overlayOf(next, overlayId)!, { startSec, endSec: round(now.endSec) });
          lengthenShot(next, at, place.id, addSec);
        },
      });
    }
  }
  if (issue.code === "LOW_TEXT_CONTRAST") {
    const own = timeline.shots.filter((shot) => shot.outputStartFrame / timeline.fps <= resolved.startSec + 0.05).at(-1);
    if (own) {
      const ownEndSec = round((own.outputStartFrame + own.frameCount) / timeline.fps);
      // It stays into the next shot, where the background is another, or it is hardly there before the cut.
      const runsOn = resolved.endSec > ownEndSec + 0.05;
      const addSec = round(Math.max(0, Math.ceil((1.2 - (ownEndSec - resolved.startSec)) * 10 - 1e-6) / 10));
      if (runsOn || addSec > 0) {
        remedies.push({
          change: `"${overlayId}": ${runsOn ? `ends with shot "${own.id}"` : "stays as it is"}${addSec > 0 ? `, and that shot is ${addSec} s longer` : ""}`,
          apply: (next, at) => {
            if (runsOn) Object.assign(overlayOf(next, overlayId)!, { startSec: round(resolved.startSec), endSec: ownEndSec });
            if (addSec > 0) lengthenShot(next, at, own.id, addSec);
          },
        });
      }
    }
    for (const [name, colorRgb] of [["white", [255, 255, 255]], ["black", [12, 14, 20]]] as const) remedies.push(set(`${name} letters`, { colorRgb: [...colorRgb], accentRgb: [...colorRgb] }));
  }
  if (fix?.startSec !== undefined && resolved.endSec - fix.startSec >= 0.6) remedies.push(set(`starts at ${fix.startSec} s`, { startSec: fix.startSec, endSec: round(resolved.endSec) }));
  if (fix?.endSec !== undefined && fix.endSec - resolved.startSec >= 0.6) remedies.push(set(`ends at ${fix.endSec} s`, { startSec: round(resolved.startSec), endSec: fix.endSec }));
  if (fix?.offsetYPx !== undefined) remedies.push(set(`offsetYPx ${fix.offsetYPx}`, { offsetYPx: fix.offsetYPx }));
  if (["TEXT_OVERLAPS_SCREEN", "SAFE_ZONE_VIOLATION", "TEXT_LEAVES_FRAME", "TEXT_OVERLAPS_FOCUS_RECT", "TEXT_COVERS_APP"].includes(issue.code)) {
    const smaller = (share: number) => ({ fontSizePx: Math.round(resolved.fontSizePx * share) });
    if (issue.code === "TEXT_LEAVES_FRAME" || issue.code === "SAFE_ZONE_VIOLATION") remedies.push(set("15% smaller", smaller(0.85)));
    const wide = timeline.resolution.width >= timeline.resolution.height * 1.1;
    const places: Array<[number, number]> = wide ? [[0.27, 0.5], [0.73, 0.5], [0.5, 0.86]] : [[0.5, 0.198], [0.5, 0.16], [0.5, 0.7], [0.5, 0.82]];
    for (const [xRatio, yRatio] of places) remedies.push(set(`at ${xRatio}, ${yRatio} of the frame`, { anchor: { xRatio, yRatio }, align: "center", offsetXPx: 0, offsetYPx: 0 }));
    if (issue.code === "TEXT_OVERLAPS_SCREEN" || issue.code === "TEXT_OVERLAPS_FOCUS_RECT") remedies.push(set("25% smaller and at the top", { ...smaller(0.75), anchor: { xRatio: wide ? 0.27 : 0.5, yRatio: wide ? 0.5 : 0.16 }, align: "center", offsetXPx: 0, offsetYPx: 0 }));
  }
  return remedies;
}

const targetOf = (issue: CritiqueIssue): string => (issue.fix?.addSec !== undefined || !issue.overlayId ? `shot ${issue.shotId}` : `text ${issue.overlayId}`);
const nameOf = (issue: CritiqueIssue): string => [issue.code, issue.shotId, issue.overlayId, issue.momentId].join("|");
const weigh = (issues: CritiqueIssue[]): number => issues.reduce((sum, issue) => sum + (issue.severity === "error" ? 100 : 1), 0);

export async function improveScene({ scene: given, approval, allow = [], maxRounds = DEFAULT_ROUNDS, onRound }: ImproveSceneOptions): Promise<ImproveSceneResult> {
  if (given.schemaVersion !== "2.0") throw new Error('Only scenes with schemaVersion "2.0" can be improved.');
  if (allow.length > 0 && !approval) throw new Error("`allow` needs an approval to compare with.");
  const start = await approveScene(given);
  const isAllowed = async (scene: SceneConfigV2Input): Promise<string | null> => {
    const own = await compareWithApproval(start, scene, [...TOUCHED, ...given.shots.map((shot) => `recording@${shot.id}` as const)]);
    if (!own.ok) return `it would also change ${own.notAllowed[0]!.path}`;
    if (!approval) return null;
    const report = await compareWithApproval(approval, scene, allow);
    return report.ok ? null : `the approved version does not let ${report.notAllowed[0]!.path} change`;
  };
  const critique = async (scene: SceneConfigV2Input) => (await critiqueScene({ scene })).issues;
  let scene = structuredClone(given);
  let issues = await critique(scene);
  const tried = new Set<string>();
  const rounds: ImproveRound[] = [];
  let stopped: ImproveSceneResult["stopped"] = "round_limit";
  for (let turn = 1; turn <= maxRounds; turn++) {
    const { timeline } = await applyActions(normalizeScene(scene));
    const changes: ImproveChange[] = [];
    const planned: Array<{ target: string; issue: CritiqueIssue; remedy: Remedy; entry: ImproveChange }> = [];
    let candidate = structuredClone(scene);
    for (const issue of [...issues].sort((a, b) => weigh([b]) - weigh([a]))) {
      const target = targetOf(issue);
      // One change at a time for each text or shot, else nobody knows which one helped.
      if (planned.some((plan) => plan.target === target)) continue;
      for (const remedy of remediesFor(issue, scene, timeline)) {
        const key = `${nameOf(issue)}>${remedy.change}`;
        if (tried.has(key)) continue;
        tried.add(key);
        const next = structuredClone(candidate);
        // A shot made longer in this round has moved what follows.
        remedy.apply(next, (await applyActions(normalizeScene(candidate))).timeline);
        const entry: ImproveChange = { target, because: `${issue.code}: ${issue.measuredValue}`, change: remedy.change, kept: false, why: "" };
        changes.push(entry);
        const refused = await isAllowed(next);
        if (refused) {
          entry.why = refused;
          continue;
        }
        candidate = next;
        planned.push({ target, issue, remedy, entry });
        break;
      }
    }
    if (planned.length === 0) {
      stopped = issues.length === 0 ? "clean" : "needs_decision";
      if (changes.length > 0) rounds.push({ round: turn, errors: issues.filter(({ severity }) => severity === "error").length, warnings: issues.filter(({ severity }) => severity !== "error").length, changes });
      break;
    }
    const after = await critique(candidate);
    const known = new Set(issues.map(nameOf));
    /** What is said about a text or a shot. A repair of a text may make its shot longer, so both count for it. */
    const concerns = (list: CritiqueIssue[], { target }: { target: string }) => list.filter((issue) => targetOf(issue) === target || `shot ${issue.shotId}` === target);
    for (const plan of planned) {
      const [before, now] = [weigh(concerns(issues, plan)), weigh(concerns(after, plan))];
      plan.entry.kept = now < before;
      plan.entry.why = plan.entry.kept ? (now === 0 ? "nothing left against it" : "less against it than before") : "it did not help, so it was taken back";
    }
    const kept = planned.filter(({ entry }) => entry.kept);
    // Something new elsewhere, such as in a shot that moved: then none of this round counts.
    const worse = weigh(after) > weigh(issues) && after.some((issue) => issue.severity === "error" && !known.has(nameOf(issue)));
    if (worse) for (const { entry } of kept) Object.assign(entry, { kept: false, why: "it caused an error elsewhere, so it was taken back" });
    if (kept.length === planned.length && !worse) [scene, issues] = [candidate, after];
    else if (kept.length > 0 && !worse) {
      const next = structuredClone(scene);
      for (const { remedy } of kept) remedy.apply(next, (await applyActions(normalizeScene(next))).timeline);
      [scene, issues] = [next, await critique(next)];
    }
    const done: ImproveRound = { round: turn, errors: issues.filter(({ severity }) => severity === "error").length, warnings: issues.filter(({ severity }) => severity !== "error").length, changes };
    rounds.push(done);
    await onRound?.(done, scene);
    if (issues.length === 0) {
      stopped = "clean";
      break;
    }
  }
  return { ok: issues.every(({ severity }) => severity !== "error"), scene, rounds, stopped, open: issues };
}
