/**
 * Keeps what has been approved. An approval records a scene as it was resolved, with the content of every
 * file it uses, so a later version can be compared with what was really approved and not only by its text.
 */
import { applyActions } from "../render/renderer.js";
import { normalizeScene, type AnySceneConfigInput, type NormalizedTimeline } from "../scene/schema.js";
import { describeUnknownName } from "../scene/suggest.js";
import { hashRecording } from "./moments.js";

export const APPROVAL_PARTS = ["copy", "text_style", "device", "camera", "timing", "recording", "background", "light", "sound", "format", "other"] as const;
/** What a creator approves or changes. `other` holds whatever has no part of its own, so nothing goes unseen. */
export type ApprovalPart = (typeof APPROVAL_PARTS)[number];

export interface SceneApproval {
  kind: "vita-mockup-3d/approval";
  scene: AnySceneConfigInput;
  resolved: NormalizedTimeline;
  /** SHA-256 of every file the scene uses. */
  files: Record<string, string>;
}

export interface ApprovalChange {
  part: ApprovalPart;
  /** Where in the resolved scene, with shots, phones and overlays by id. */
  path: string;
  before?: unknown;
  after?: unknown;
}

export interface ApprovalReport {
  /** False when something outside `allow` changed. */
  ok: boolean;
  allowed: ApprovalPart[];
  changedParts: ApprovalPart[];
  notAllowed: ApprovalChange[];
  allowedChanges: ApprovalChange[];
}

/** The first of these names in a path decides its part. */
const PART_OF: Record<string, ApprovalPart> = {
  recordings: "recording", screenSegment: "recording", coverScreenSegment: "recording",
  audio: "sound",
  background: "background", backgroundOrbs: "background", edgeScrims: "background",
  lighting: "light", shadow: "light", glassReflectionIntensity: "light",
  framing: "camera", viewport: "camera", motion: "camera", motionPreset: "camera", focusRect: "camera", actionTarget: "camera",
  blurKeyframes: "camera", opacityKeyframes: "camera", foldKeyframes: "camera",
  deviceBlurPx: "camera", deviceBlurStartSec: "camera",
  deviceId: "device", devices: "device",
  transitionIn: "timing", startFrame: "timing", frameCount: "timing", durationSec: "timing", outputStartFrame: "timing", shotIndex: "timing",
  totalFrames: "timing", totalDurationSec: "timing", outputTotalFrames: "timing", outputDurationSec: "timing", beatSnappedBoundariesSec: "timing",
  resolution: "format", fps: "format", safeZone: "format",
  typographyPreset: "text_style",
};
const COPY_FIELDS = new Set(["text", "imagePath", "iconPath"]);
const TIME_FIELDS = new Set(["startSec", "endSec", "shotId"]);
/** These describe the recording; the rest of `action` is how the camera treats it. */
const ACTION_RECORDING_FIELDS = new Set(["startSec", "endSec", "rect", "textPx"]);
const FILE_FIELDS = new Set(["path", "imagePath", "fontPath", "iconPath"]);

function partOf(keys: string[]): ApprovalPart {
  if (keys[0] === "overlays") {
    // A whole overlay added or removed is a change of what the video says.
    if (keys.length <= 2 || COPY_FIELDS.has(keys.at(-1)!)) return "copy";
    return TIME_FIELDS.has(keys[2]!) ? "timing" : "text_style";
  }
  const action = keys.indexOf("action");
  if (action > 0) return keys.length === action + 1 || ACTION_RECORDING_FIELDS.has(keys[action + 1]!) ? "recording" : "camera";
  if (keys[0] === "shots" && keys.length === 2) return "timing";
  // A phone's own fields count for themselves; the phone as a whole is the device.
  const named = keys.filter((key) => key !== "devices").map((key) => (Object.hasOwn(PART_OF, key) ? PART_OF[key] : undefined)).find((part) => part !== undefined);
  return named ?? (keys.includes("devices") ? "device" : "other");
}

/** Every value of a tree by path. Lists of things with ids are read by id, so moving one is not a change of all. */
function flatten(value: unknown, keys: string[], out: Map<string, { keys: string[]; value: unknown }>): void {
  if (value === undefined) return;
  if (value !== null && typeof value === "object") {
    const entries = Array.isArray(value)
      ? value.map((item, i): [string, unknown] => [typeof (item as { id?: unknown } | null)?.id === "string" ? (item as { id: string }).id : String(i), item])
      : Object.entries(value);
    if (entries.length > 0) {
      for (const [key, item] of entries) flatten(item, [...keys, key], out);
      return;
    }
  }
  out.set(keys.join("."), { keys, value });
}

function filesOf(timeline: NormalizedTimeline): string[] {
  const values = new Map<string, { keys: string[]; value: unknown }>();
  flatten(timeline, [], values);
  return [...new Set([...values.values()].filter(({ keys, value }) => FILE_FIELDS.has(keys.at(-1)!) && typeof value === "string" && value !== "").map(({ value }) => value as string))].sort();
}

/** Records a scene as approved. Its files must exist. */
export async function approveScene(scene: AnySceneConfigInput): Promise<SceneApproval> {
  const { timeline } = await applyActions(normalizeScene(scene));
  const files: Record<string, string> = {};
  for (const file of filesOf(timeline)) files[file] = await hashRecording(file);
  // As it will be read back from a file: without undefined values.
  return JSON.parse(JSON.stringify({ kind: "vita-mockup-3d/approval", scene, resolved: timeline, files })) as SceneApproval;
}

export function isApproval(value: unknown): value is SceneApproval {
  return typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "vita-mockup-3d/approval" && "resolved" in value && "files" in value;
}

export function parseApprovalParts(names: string[]): ApprovalPart[] {
  return names.map((name) => {
    const part = APPROVAL_PARTS.find((known) => known === name);
    if (!part) throw new Error(describeUnknownName("part", name, APPROVAL_PARTS));
    return part;
  });
}

/** Lists what differs from an approval, and whether any of it was not allowed to. */
export async function compareWithApproval(approval: SceneApproval, scene: AnySceneConfigInput, allow: ApprovalPart[] = []): Promise<ApprovalReport> {
  const now = await approveScene(scene);
  const [before, after] = [approval, now].map(({ resolved, files }) => {
    const values = new Map<string, { keys: string[]; value: unknown }>();
    flatten(resolved, [], values);
    // The same name with other content is a change of the part that uses the file.
    for (const { keys, value } of [...values.values()]) {
      if (FILE_FIELDS.has(keys.at(-1)!) && typeof value === "string" && files[value]) values.set(`${keys.join(".")}#content`, { keys, value: files[value] });
    }
    return values;
  }) as [Map<string, { keys: string[]; value: unknown }>, Map<string, { keys: string[]; value: unknown }>];
  const changes: ApprovalChange[] = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const [a, b] = [before.get(path), after.get(path)];
    if (a && b && JSON.stringify(a.value) === JSON.stringify(b.value)) continue;
    changes.push({ part: partOf((a ?? b)!.keys), path, ...(a ? { before: a.value } : {}), ...(b ? { after: b.value } : {}) });
  }
  const notAllowed = changes.filter((change) => !allow.includes(change.part));
  return {
    ok: notAllowed.length === 0, allowed: allow,
    changedParts: APPROVAL_PARTS.filter((part) => changes.some((change) => change.part === part)),
    notAllowed, allowedChanges: changes.filter((change) => allow.includes(change.part)),
  };
}
