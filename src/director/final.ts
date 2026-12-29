/**
 * The way to a finished video: compares with the approval, criticises the scene, renders it, and says in one
 * place whether the result may be called finished. A check that was left out is said to be left out.
 */
import { getBuildInfo, type BuildInfo } from "../build-info.js";
import { withCancel } from "../cancel.js";
import { renderVideo, type RenderVideoOptions, type RenderVideoResult } from "../render/renderer.js";
import { normalizeScene, type VideoPurpose } from "../scene/schema.js";
import { compareWithApproval, type ApprovalAllowance, type ApprovalReport, type SceneApproval } from "./approved.js";
import { critiqueScene, type CritiqueIssue, type CritiqueReport } from "./critique.js";
import { hashRecording, purposeOf } from "./moments.js";

export interface Acceptance {
  /**
   * `verified`: every automatic check ran and passed. That says nothing about whether a text is true of the
   * picture, or whether the ad is good: only someone who looks can tell. `unverified`: rendered, but something nobody could check.
   * `bypassed`: checks were left out on request. `draft`: a preview, never a finished video.
   */
  status: "verified" | "unverified" | "bypassed" | "draft";
  /** Why it is not `verified`. */
  reasons: string[];
  purpose?: VideoPurpose;
  /** What an approval lets through, when one was given. */
  approval?: Pick<ApprovalReport, "allowed" | "changedParts" | "sameBuild">;
  /** SHA-256 of the video this is about. */
  outputSha256: string;
  build: BuildInfo;
}

export interface RenderFinalOptions extends Omit<RenderVideoOptions, "allowContentProblems"> {
  /** Refuses the render when the scene differs from it outside `allow`. */
  approval?: SceneApproval;
  allow?: ApprovalAllowance[];
  /** Renders although the critique would refuse. The result says so. */
  skipCritique?: boolean;
}

export type RenderFinalResult =
  | { ok: false; blockedBy: "approval"; approval: ApprovalReport }
  | { ok: false; blockedBy: "critique"; critique: CritiqueReport }
  | (RenderVideoResult & { ok: true; acceptance: Acceptance; critiqueWarnings: CritiqueIssue[] });

export async function renderFinal(options: RenderFinalOptions): Promise<RenderFinalResult> {
  return withCancel(options.signal, () => checkAndRender(options));
}

async function checkAndRender({ approval, allow = [], skipCritique = false, ...options }: RenderFinalOptions): Promise<RenderFinalResult> {
  if (allow.length > 0 && !approval) throw new Error("`allow` needs an approval to compare with.");
  const report = approval ? await compareWithApproval(approval, options.scene, allow) : undefined;
  if (report && !report.ok) return { ok: false, blockedBy: "approval", approval: report };

  const draft = Boolean(options.draft);
  const critique = draft || skipCritique ? undefined : await critiqueScene({ scene: options.scene, ...(options.runtime ? { runtime: options.runtime } : {}) });
  if (critique && !critique.ok) return { ok: false, blockedBy: "critique", critique };

  const rendered = await renderVideo({ ...options, allowContentProblems: skipCritique });
  const purpose = purposeOf(normalizeScene(options.scene));
  const reasons: string[] = [];
  if (draft) reasons.push("Rendered as a draft: smaller, and without the critique.");
  else if (skipCritique) reasons.push("The critique was skipped.", ...rendered.warnings);
  else if (!purpose) reasons.push("The scene does not say what the video is for, so what it has to show was not checked.");
  return {
    ...rendered, ok: true, critiqueWarnings: critique?.issues ?? [],
    acceptance: {
      status: draft ? "draft" : skipCritique ? "bypassed" : purpose ? "verified" : "unverified",
      reasons, ...(purpose ? { purpose } : {}),
      ...(report ? { approval: { allowed: report.allowed, changedParts: report.changedParts, sameBuild: report.sameBuild } } : {}),
      outputSha256: await hashRecording(options.outputPath), build: await getBuildInfo(),
    },
  };
}
