/**
 * Keeps what has been approved. An approval records a scene as it was resolved, with the content of every
 * file it uses, so a later version can be compared with what was really approved and not only by its text.
 */
import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { PACKAGE_ROOT } from "../package-root.js";
import path from "node:path";
import { getBuildInfo, type BuildInfo } from "../build-info.js";
import { publishOutput } from "../media/publish.js";
import { createOverlayMeasurer } from "../render/overlay.js";
import { applyActions } from "../render/renderer.js";
import { normalizeScene, type AnySceneConfigInput, type NormalizedTimeline, type ResolvedOverlay } from "../scene/schema.js";
import { describeUnknownName } from "../scene/suggest.js";
import { hashRecording } from "./moments.js";

export const APPROVAL_PARTS = ["copy", "text_style", "shots", "device", "camera", "timing", "recording", "requirements", "background", "light", "sound", "format", "emphasis", "other"] as const;
/** What a creator approves or changes. `other` holds whatever has no part of its own, so nothing goes unseen. */
export type ApprovalPart = (typeof APPROVAL_PARTS)[number];
/** A part that may change: everywhere, or only in the shot, phone, text or moment with this id. */
export type ApprovalAllowance = ApprovalPart | `${ApprovalPart}@${string}`;

/** Where a text stands, in pixels of the frame, at a time when it is settled. */
type Place = [x: number, y: number, width: number, height: number];

export interface SceneApproval {
  kind: "vita-mockup-3d/approval";
  scene: AnySceneConfigInput;
  resolved: NormalizedTimeline;
  /** SHA-256 of every file the scene uses. */
  files: Record<string, string>;
  /** Where each text stands. Approvals of 2.3.1 and before have none. */
  places?: Record<string, Place>;
  /** The package it was approved with. Approvals of 2.3.1 and before do not say. */
  build?: BuildInfo;
}

export interface ApprovalChange {
  part: ApprovalPart;
  /** Where in the resolved scene, with shots, phones and overlays by id. */
  path: string;
  before?: unknown;
  after?: unknown;
  /** The shots, phones, texts and moments it lies in, outermost first. */
  ids: string[];
  /** Set when the approved scene itself now gives this value: another package made the change, not an edit. */
  cause?: "package";
}

export interface ApprovalReport {
  /** False when something outside `allow` changed. */
  ok: boolean;
  allowed: ApprovalAllowance[];
  changedParts: ApprovalPart[];
  notAllowed: ApprovalChange[];
  allowedChanges: ApprovalChange[];
  /** Whether this is the build it was approved with. Another one can draw the same scene differently. */
  sameBuild: boolean | "unknown";
}

/** The first of these fields on a path decides its part. */
const PART_OF: Record<string, ApprovalPart> = {
  recordings: "recording", screenSegment: "recording", coverScreenSegment: "recording",
  purpose: "requirements",
  audio: "sound",
  background: "background", backgroundOrbs: "background", edgeScrims: "background",
  lighting: "light", shadow: "light", glassReflectionIntensity: "light",
  framing: "camera", viewport: "camera", motion: "camera", motionPreset: "camera", focusRect: "camera", actionTarget: "camera",
  blurKeyframes: "camera", opacityKeyframes: "camera", foldKeyframes: "camera",
  deviceBlurPx: "camera", deviceBlurStartSec: "camera",
  deviceId: "device", materialMode: "device",
  transitionIn: "timing", startFrame: "timing", frameCount: "timing", durationSec: "timing", outputStartFrame: "timing", shotIndex: "timing",
  totalFrames: "timing", totalDurationSec: "timing", outputTotalFrames: "timing", outputDurationSec: "timing", targetDurationSec: "requirements", beatSnappedBoundariesSec: "timing",
  kind: "shots",
  resolution: "format", fps: "format", safeZone: "format",
  typographyPreset: "text_style",
};
const COPY_FIELDS = new Set(["text", "imagePath", "iconPath"]);
const TIME_FIELDS = new Set(["startSec", "endSec", "shotId"]);
/** These describe the recording; the rest of `action` is how the camera treats it. */
const ACTION_RECORDING_FIELDS = new Set(["startSec", "endSec", "rect", "textPx"]);
/** Of a moment, these are read from the recording and move with another one. The rest is what the video has to show. */
const MOMENT_RECORDING_FIELDS = new Set(["startSec", "endSec", "rect", "check"]);
/** Where the pointed-out part is in the recording; the rest is how it is pointed out. */
const EMPHASIS_RECORDING_FIELDS = new Set(["region", "follow", "track"]);
const FILE_FIELDS = new Set(["path", "imagePath", "fontPath", "iconPath"]);
/** What it means that a whole entry of a list is there or gone. */
const PART_OF_ITEM: Record<string, ApprovalPart> = { overlays: "copy", shots: "shots", devices: "device", moments: "requirements", emphasis: "emphasis" };

/** A name on the way to a value: a field of the schema, or an entry of a list by its id or number. */
interface Step {
  name: string;
  item?: "id" | "index";
}
interface Leaf {
  steps: Step[];
  value: unknown;
}

const fieldsOf = (steps: Step[]): string[] => steps.filter((step) => !step.item).map((step) => step.name);
const idsOf = (steps: Step[]): string[] => steps.filter((step) => step.item === "id").map((step) => step.name);
/** Ids may hold any character, so a joined path could stand for two places. */
const keyOf = (steps: Step[]): string => JSON.stringify(steps.map((step) => [step.name, step.item ?? 0]));
const pathOf = (steps: Step[]): string => steps.map((step) => step.name).join(".");

/** By the fields on the way only: an id can have any name, also that of a field. */
function partOf(steps: Step[]): ApprovalPart {
  const fields = fieldsOf(steps);
  if (steps.at(-1)?.item === "id") return PART_OF_ITEM[fields.at(-1)!] ?? "other";
  if (fields[0] === "overlays") {
    const field = fields[1];
    if (COPY_FIELDS.has(fields.at(-1)!) || field === "counter" || field === "donut") return "copy";
    if (field === "callout" && /^(subtitle|badgeText|metaRightText)$/.test(fields[2] ?? "")) return "copy";
    return TIME_FIELDS.has(field!) ? "timing" : "text_style";
  }
  if (fields.includes("moments")) return MOMENT_RECORDING_FIELDS.has(fields[fields.indexOf("moments") + 1]!) ? "recording" : "requirements";
  const action = fields.indexOf("action");
  if (action > 0) return fields.length === action + 1 || ACTION_RECORDING_FIELDS.has(fields[action + 1]!) ? "recording" : "camera";
  const emphasis = fields.indexOf("emphasis");
  if (emphasis > 0) return EMPHASIS_RECORDING_FIELDS.has(fields[emphasis + 1]!) ? "recording" : "emphasis";
  // A phone's own fields count for themselves; the phone as a whole is the device.
  const named = fields.map((field) => (Object.hasOwn(PART_OF, field) ? PART_OF[field] : undefined)).find((part) => part !== undefined);
  return named ?? (fields.includes("devices") ? "device" : "other");
}

const idOf = (item: unknown): string | undefined => {
  const id = (item as { id?: unknown } | null)?.id;
  return typeof id === "string" ? id : undefined;
};

/** The names of the entries of a list. A repeated id gets a number, so that no entry hides another. */
function entriesOf(list: unknown[]): Array<{ step: Step; item: unknown }> {
  const seen = new Map<string, number>();
  return list.map((item, i) => {
    const id = idOf(item);
    if (id === undefined) return { step: { name: String(i), item: "index" }, item };
    const count = (seen.get(id) ?? 0) + 1;
    seen.set(id, count);
    return { step: { name: count === 1 ? id : `${id}#${count}`, item: "id" }, item };
  });
}

/** Every value of a tree by path. Lists of things with ids are read by id, so moving one is not a change of all. */
function flatten(value: unknown, steps: Step[], out: Map<string, Leaf>): void {
  if (value === undefined) return;
  if (Array.isArray(value)) {
    // An empty list says the same as none.
    for (const { step, item } of entriesOf(value)) flatten(item, [...steps, step], out);
    return;
  }
  if (value !== null && typeof value === "object" && Object.keys(value).length > 0) {
    for (const [name, item] of Object.entries(value)) flatten(item, [...steps, { name }], out);
    return;
  }
  out.set(keyOf(steps), { steps, value });
}

function filesOf(timeline: NormalizedTimeline): string[] {
  const values = new Map<string, Leaf>();
  flatten(timeline, [], values);
  return [...new Set([...values.values()].filter(({ steps, value }) => FILE_FIELDS.has(steps.at(-1)!.name) && typeof value === "string" && value !== "").map(({ value }) => value as string))].sort();
}

/** Where every text stands in the middle of its time, which also depends on the texts above and below it. */
async function measurePlaces(timeline: NormalizedTimeline): Promise<Record<string, Place>> {
  const { overlays, resolution, safeZone } = timeline;
  const measurer = await createOverlayMeasurer({ ...resolution, overlays, layoutSafeZone: safeZone });
  const places: Record<string, Place> = {};
  for (const { step, item } of entriesOf(overlays)) {
    const overlay = item as ResolvedOverlay;
    const found = measurer.measureAtTime((overlay.startSec + overlay.endSec) / 2).find((placement) => placement.overlay === overlay);
    if (found) places[step.name] = [found.rect.x, found.rect.y, found.rect.width, found.rect.height].map((n) => Math.round(n * 10) / 10) as Place;
  }
  return places;
}

/** Records a scene as approved. Its files must exist. */
export async function approveScene(scene: AnySceneConfigInput): Promise<SceneApproval> {
  const { timeline } = await applyActions(normalizeScene(scene));
  const files: Record<string, string> = {};
  for (const file of filesOf(timeline)) files[file] = await hashRecording(file);
  const [places, build] = await Promise.all([measurePlaces(timeline), getBuildInfo()]);
  // As it will be read back from a file: without undefined values.
  return JSON.parse(JSON.stringify({ kind: "vita-mockup-3d/approval", scene, resolved: timeline, files, places, build })) as SceneApproval;
}

export function isApproval(value: unknown): value is SceneApproval {
  return typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "vita-mockup-3d/approval" && "resolved" in value && "files" in value;
}

/** Reads names such as `background` and `copy@cta-main`. */
export function parseApprovalParts(names: string[]): ApprovalAllowance[] {
  return names.map((name): ApprovalAllowance => {
    const at = name.indexOf("@");
    const word = at < 0 ? name : name.slice(0, at);
    const part = APPROVAL_PARTS.find((known) => known === word);
    if (!part) throw new Error(describeUnknownName("part", word, APPROVAL_PARTS));
    if (at < 0) return part;
    if (at === name.length - 1) throw new Error(`"${name}" names no id. Write ${part}@<id>, or ${part} for all.`);
    return `${part}@${name.slice(at + 1)}`;
  });
}

const isAllowed = (change: ApprovalChange, allow: ApprovalAllowance[]): boolean =>
  allow.some((rule) => rule === change.part || (rule.startsWith(`${change.part}@`) && change.ids.includes(rule.slice(change.part.length + 1))));

function valuesOf({ resolved }: SceneApproval): Map<string, Leaf> {
  const values = new Map<string, Leaf>();
  flatten(resolved, [], values);
  return values;
}

/** The content of a file counts, not its name: another file under the old name is a change, a moved one is not. */
const contentOf = ({ steps, value }: Leaf, files: Record<string, string>): string =>
  FILE_FIELDS.has(steps.at(-1)!.name) && typeof value === "string" && files[value] ? `sha256:${files[value]}` : JSON.stringify(value);

/** Overlays that are on at the same time and lie in one stack, or on each other at the same depth, depend on their order. */
function ordersThatMatter(before: ResolvedOverlay[], after: ResolvedOverlay[]): { before: string[]; after: string[] } | null {
  const [a, b] = [before, after].map((list) => entriesOf(list).map(({ step, item }) => ({ id: step.name, overlay: item as ResolvedOverlay })));
  const place = new Map(b!.map(({ id }, i) => [id, i]));
  const shared = a!.filter(({ id }) => place.has(id));
  const swapped = new Set<string>();
  for (const [i, first] of shared.entries()) {
    for (const second of shared.slice(i + 1)) {
      if (place.get(first.id)! < place.get(second.id)!) continue;
      const [x, y] = [first.overlay, second.overlay];
      const together = x.startSec < y.endSec && y.startSec < x.endSec;
      const sameStack = !x.anchor && !y.anchor && x.slot === y.slot;
      if (together && (sameStack || x.zIndex === y.zIndex)) swapped.add(first.id).add(second.id);
    }
  }
  if (swapped.size === 0) return null;
  return { before: a!.map(({ id }) => id).filter((id) => swapped.has(id)), after: b!.map(({ id }) => id).filter((id) => swapped.has(id)) };
}

function orderOf(list: ReadonlyArray<{ id: string }>, other: ReadonlyArray<{ id: string }>): string[] {
  const names = new Set(entriesOf([...other]).map(({ step }) => step.name));
  return entriesOf([...list]).map(({ step }) => step.name).filter((name) => names.has(name));
}

/** Order is not a value of any entry, so it is compared on its own. */
function findOrderChanges(before: NormalizedTimeline, after: NormalizedTimeline): ApprovalChange[] {
  const changes: ApprovalChange[] = [];
  const overlays = ordersThatMatter(before.overlays, after.overlays);
  if (overlays) changes.push({ part: "text_style", path: "overlays (order)", ...overlays, ids: overlays.before });
  const lists: Array<{ part: ApprovalPart; path: string; ids: string[]; a: Array<{ id: string }>; b: Array<{ id: string }> }> = [
    { part: "shots", path: "shots (order)", ids: [], a: before.shots, b: after.shots },
    ...before.shots.flatMap((shot) => {
      const same = after.shots.find(({ id }) => id === shot.id);
      return same ? [{ part: "device" as const, path: `shots.${shot.id}.devices (order)`, ids: [shot.id], a: shot.devices, b: same.devices }] : [];
    }),
  ];
  for (const { part, path: where, ids, a, b } of lists) {
    const [was, is] = [orderOf(a, b), orderOf(b, a)];
    if (was.join("\0") !== is.join("\0")) changes.push({ part, path: where, before: was, after: is, ids });
  }
  return changes;
}

/** A place is compared to a pixel: measuring text rounds differently by a fraction of one. */
const PLACE_TOLERANCE_PX = 1;

/** Texts nobody touched that stand elsewhere, for example because the one above has become longer. */
function findMovedTexts(before: SceneApproval, after: SceneApproval, touched: ReadonlySet<string>): ApprovalChange[] {
  if (!before.places) return [];
  return Object.entries(after.places!).flatMap(([id, place]) => {
    const was = before.places![id];
    if (!was || touched.has(id) || was.every((n, i) => Math.abs(n - place[i]!) <= PLACE_TOLERANCE_PX)) return [];
    return [{ part: "text_style" as const, path: `overlays.${id} (place)`, before: was, after: place, ids: [id] }];
  });
}

function findChanges(before: SceneApproval, after: SceneApproval): ApprovalChange[] {
  const [a, b] = [valuesOf(before), valuesOf(after)];
  const entries = (values: Map<string, Leaf>): Set<string> => {
    const keys = new Set<string>();
    for (const { steps } of values.values()) steps.forEach((step, i) => { if (step.item === "id") keys.add(keyOf(steps.slice(0, i + 1))); });
    return keys;
  };
  const [itemsBefore, itemsAfter] = [entries(a), entries(b)];
  const changes = new Map<string, ApprovalChange>();
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const [was, is] = [a.get(key), b.get(key)];
    if (was && is && contentOf(was, before.files) === contentOf(is, after.files)) continue;
    const { steps } = (was ?? is)!;
    // An entry that is new or gone is one change, not one for each of its values.
    const depth = steps.findIndex((step, i) => step.item === "id" && itemsBefore.has(keyOf(steps.slice(0, i + 1))) !== itemsAfter.has(keyOf(steps.slice(0, i + 1))));
    if (depth >= 0) {
      const item = steps.slice(0, depth + 1);
      const side = itemsBefore.has(keyOf(item)) ? "before" : "after";
      changes.set(keyOf(item), { part: partOf(item), path: pathOf(item), [side]: side === "before" ? "there" : "new", ids: idsOf(item) });
      continue;
    }
    const isFile = FILE_FIELDS.has(steps.at(-1)!.name);
    const show = (leaf: Leaf | undefined, files: Record<string, string>) => (leaf && isFile && files[leaf.value as string] ? `${String(leaf.value)} (${files[leaf.value as string]!.slice(0, 12)})` : leaf?.value);
    changes.set(key, { part: partOf(steps), path: pathOf(steps), ...(was ? { before: show(was, before.files) } : {}), ...(is ? { after: show(is, after.files) } : {}), ids: idsOf(steps) });
  }
  const own = [...changes.values(), ...findOrderChanges(before.resolved, after.resolved)];
  const touched = new Set(own.filter(({ path: where }) => where.startsWith("overlays")).flatMap(({ ids }) => ids));
  return [...own, ...findMovedTexts(before, after, touched)];
}

/** Lists what differs from an approval, and whether any of it was not allowed to. */
export async function compareWithApproval(approval: SceneApproval, scene: AnySceneConfigInput, allow: ApprovalAllowance[] = []): Promise<ApprovalReport> {
  const now = await approveScene(scene);
  const changes = findChanges(approval, now);
  const known = new Set([approval, now].flatMap((side) => [...valuesOf(side).values()].flatMap(({ steps }) => idsOf(steps))));
  for (const rule of allow) {
    const id = rule.includes("@") ? rule.slice(rule.indexOf("@") + 1) : undefined;
    if (id !== undefined && !known.has(id)) throw new Error(`"${rule}": ${describeUnknownName("id", id, [...known])}`);
  }
  const sameBuild = approval.build ? approval.build.fingerprint === now.build!.fingerprint : "unknown";
  if (changes.length > 0 && sameBuild !== true) {
    // The approved scene, read by this package. Files it needs may be gone, and then the cause stays open.
    const reread = await approveScene(approval.scene).catch(() => null);
    const drift = new Map((reread ? findChanges(approval, reread) : []).map((change) => [change.path, JSON.stringify(change.after)]));
    for (const change of changes) if (drift.has(change.path) && drift.get(change.path) === JSON.stringify(change.after)) change.cause = "package";
  }
  const notAllowed = changes.filter((change) => !isAllowed(change, allow));
  return {
    ok: notAllowed.length === 0, allowed: allow,
    changedParts: APPROVAL_PARTS.filter((part) => changes.some((change) => change.part === part)),
    notAllowed, allowedChanges: changes.filter((change) => isAllowed(change, allow)), sameBuild,
  };
}

const keptName = (file: string, sha256: string): string => sha256 + path.extname(file).toLowerCase();

/** Copies the files of an approval to a folder, named by content, so that it can be restored when one is replaced or lost. */
export async function keepApprovedFiles(approval: SceneApproval, folder: string): Promise<{ folder: string; files: number; bytes: number }> {
  await mkdir(folder, { recursive: true });
  let bytes = 0;
  for (const [file, sha256] of Object.entries(approval.files)) {
    if ((await hashRecording(file)) !== sha256) throw new Error(`"${file}" is not the file that was approved any more; approve the scene again.`);
    const target = path.join(folder, keptName(file, sha256));
    bytes += (await stat(file)).size;
    if ((await hashRecording(target).catch(() => null)) === sha256) continue;
    await publishOutput(target, true, [file], (tempPath) => copyFile(file, tempPath));
  }
  return { folder, files: Object.keys(approval.files).length, bytes };
}

export interface RestoredScene {
  scene: AnySceneConfigInput;
  /** Files that had been replaced or lost, and the kept copies the scene now uses. */
  replaced: Array<{ path: string; kept: string }>;
  sameBuild: boolean | "unknown";
}

/** The approved scene with every file as it was approved: from its old place, or from the folder of `keepApprovedFiles`. */
export async function restoreApproved(approval: SceneApproval, folder?: string): Promise<RestoredScene> {
  const replaced: RestoredScene["replaced"] = [];
  const lost: string[] = [];
  for (const [file, sha256] of Object.entries(approval.files)) {
    if ((await hashRecording(file).catch(() => null)) === sha256) continue;
    const kept = folder === undefined ? undefined : path.join(folder, keptName(file, sha256));
    if (kept !== undefined && (await hashRecording(kept).catch(() => null)) === sha256) replaced.push({ path: file, kept: kept.replaceAll("\\", "/") });
    else lost.push(file);
  }
  if (lost.length > 0) {
    throw new Error(`These files are not as they were approved, and ${folder === undefined ? "no folder with copies was given" : `"${folder}" has no copy of them`}: ${lost.join(", ")}. Put the original files back.`);
  }
  const from = new Map(replaced.map(({ path: file, kept }) => [file, kept]));
  const sameBuild = approval.build ? approval.build.fingerprint === (await getBuildInfo()).fingerprint : "unknown";
  return { scene: relocate(approval.scene, from), replaced, sameBuild };
}

function relocate(scene: AnySceneConfigInput, from: Map<string, string>): AnySceneConfigInput {
  const swap = (value: unknown, field?: string): unknown => {
    if (Array.isArray(value)) return value.map((item) => swap(item));
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, swap(item, name)]));
    return typeof value === "string" && field !== undefined && FILE_FIELDS.has(field) ? (from.get(value) ?? value) : value;
  };
  return swap(scene) as AnySceneConfigInput;
}

/** Export an editable scene and its referenced assets. Never overwrite an existing project. */
export async function handoffScene(scene: AnySceneConfigInput, folder: string, tarball?: string) {
  const approval = await approveScene(scene);
  const mapped = new Map<string, string>();
  const files = new Map<string, string>();
  for (const [source, digest] of Object.entries(approval.files)) {
    const dest = "assets/" + keptName(source, digest);
    mapped.set(source, dest);
    files.set(dest, digest);
  }
  const portable = relocate(scene, mapped);
  const build = await getBuildInfo();
  await mkdir(folder);
  await keepApprovedFiles(approval, path.join(folder, "assets"));
  for (const [dest, digest] of files) {
    if (await hashRecording(path.join(folder, dest)) !== digest) throw new Error("Copy mismatch: " + dest);
  }
  const save = (file: string, data: string) => writeFile(path.join(folder, file), data, { flag: "wx" });
  const data = JSON.stringify(portable, null, 2);
  await save("scene.json", data);
  const assetCount = files.size;
  await save("package.json", JSON.stringify({ name: "device-render-project", private: true }, null, 2));
  if (tarball) {
    const digest = await hashRecording(tarball);
    const dest = path.join(folder, "renderer.tgz");
    await copyFile(tarball, dest);
    if (await hashRecording(dest) !== digest) throw new Error("Tarball copy mismatch");
    files.set("renderer.tgz", digest);
    await copyFile(path.join(PACKAGE_ROOT, "docs/setup.mjs"), path.join(folder, "setup.mjs"));
  }
  await save("README.txt", [
    "Run from this directory with Node 20+, ffmpeg and ffprobe on PATH.",
    ...(tarball ? [
      "Verify the trusted project before editing. Run node setup.mjs once in the unmodified project.",
      "Use the printed CLI path in place of CLI below. Do not zip .runtime-* or node_modules.",
      "node CLI validate scene.json --critique",
      "node CLI render --scene scene.json --out output.mp4",
      "After edits use node CLI handoff scene.json --tarball renderer.tgz --out new-project",
    ] : [
      "Use the exact build. For published releases run inside the extracted project only:",
      'npm install --prefix . --workspaces=false --ignore-scripts vita-mockup-3d@' + build.version + ' @napi-rs/canvas@1.0.13',
      "node node_modules/vita-mockup-3d/dist/cli.js validate scene.json --critique",
      "node node_modules/vita-mockup-3d/dist/cli.js render --scene scene.json --out output.mp4",
    ]),
    "Edit scene.json to make another version. The original authoring scripts are not required.",
    "Check the build fingerprint in manifest.json and supply any system fonts used by this scene.",
  ].join("\n"));
  files.set("scene.json", await hashRecording(path.join(folder, "scene.json")));
  await save("manifest.json", JSON.stringify({ build, sha256: Object.fromEntries(files) }, null, 2));
  return { folder, assets: assetCount, build };
}
