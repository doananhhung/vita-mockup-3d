// project/v1 public wire types.
import type { AdBriefInput, SceneConfigV2Input, ApprovalAllowance, SafeZonePresetId } from "../index.js";

export type Id = string;
export type Target = { width: number; height: number; safeZone?: SafeZonePresetId };
export type Timing = { exactFrames: number; maxFrames?: never } | { maxFrames: number; exactFrames?: never };
export type Output =
  | (Target & { kind: "mp4"; fps: number; timing: Timing; audio: "any" | "silent" | "required" })
  | (Target & { kind: "png"; frame: number; transparent: boolean });
export type Rules = {
  output: Output;
  deviceId?: string;
  cta?: { overlayId: Id; text: string };
  moments?: { momentId: Id; shotId: Id; labelId?: Id; minVisibleFrames: number }[];
  windows?: { shotId: Id; start: number; endExclusive: number }[];
};
export type Plan = { mode: "brief"; brief: AdBriefInput } | { mode: "scene"; scene: SceneConfigV2Input };
type Child = { parent: Id; version: Id; allow: ApprovalAllowance[]; rules?: Rules };
export type Change =
  | { op: "copy"; overlayId: Id; text: string }
  | { op: "shot"; shotId: Id; value: SceneConfigV2Input["shots"][number] }
  | { op: "scene"; value: SceneConfigV2Input };
export type Request =
  | { action: "check"; needs: ("core" | "decode" | "text" | "encode" | "png")[] }
  | { action: "concept"; version: Id; idea: string; plan: Plan; rules: Rules }
  | ({ action: "derive"; kind: "variant" | "revision"; changes: [Change, ...Change[]] } & Child)
  | { action: "inspect"; version: Id }
  | { action: "confirm"; version: Id; reviewHash: string }
  | { action: "approve"; version: Id; sceneHash: string }
  | { action: "render"; version: Id; outputPath: string; quality: "preview"; frame: number }
  | { action: "render"; version: Id; outputPath: string; quality: "draft" | "final" }
  | { action: "bundle"; version: Id; directory: string }
  | { action: "restore"; directory: string };
export type Command = { api: "project/v1"; project: Id; requestId: Id; request: Request };
export type Problem = {
  code:
    | "INVALID_INPUT"
    | "MISSING_DEPENDENCY"
    | "ASSET_MISSING"
    | "ASSET_CHANGED"
    | "BUILD_MISMATCH"
    | "DURATION_CONFLICT"
    | "FORMAT_CONFLICT"
    | "TIMING_CONFLICT"
    | "CTA_CHANGED"
    | "UI_HIDDEN"
    | "CHANGE_DENIED"
    | "REVIEW_REQUIRED"
    | "DUPLICATE"
    | "CONFLICT"
    | "UNSUPPORTED"
    | "RENDER_FAILED";
  field: string;
  expected?: unknown;
  actual?: unknown;
  next: string;
};
export type Receipt =
  | { type: "capabilities"; available: string[] }
  | { type: "version"; version: Id; sceneHash: string; frames: number; scenePath: string; parent?: Id }
  | { type: "review"; version: Id; reviewHash: string; sheet: string; issues: Problem[] }
  | { type: "approval"; version: Id; sceneHash: string; approvalPath: string }
  | { type: "bundle"; version: Id; manifestPath: string }
  | { type: "artifact"; version: Id; path: string; sha256: string; quality: "preview" | "draft" | "final" };
export type Result = { requestId: Id; warnings: string[]; elapsedMs: number } & (
  | { status: "ok"; result: Receipt }
  | { status: "needs_input" | "blocked" | "failed"; problems: [Problem, ...Problem[]] }
);
export interface ProjectAPI {
  execute(command: Command, options: { root: string; signal?: AbortSignal }): Promise<Result>;
}
