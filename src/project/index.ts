import path from "node:path";
import { mkdir, realpath, rm, readdir } from "node:fs/promises";
import { getBuildInfo } from "../build-info.js";
import { approveScene } from "../director/approved.js";
import { confirmRecordings, reviewMoments } from "../director/swap.js";
import { normalizeScene, type SceneConfigV2Input as Scene } from "../scene/schema.js";
import type { Command, ProjectAPI, Receipt, Result } from "./contract.js";
import { parseCommand, id } from "./schema.js";
import { edit, enforce, deny, fromBrief, Refusal } from "./plan.js";
import { problem, validateProjectScene } from "./validate.js";
import { capabilities, render } from "./render.js";
import {
  bundle,
  restore,
  digest,
  exists,
  fingerprint,
  json,
  load,
  local,
  resolveFiles,
  save,
  sha,
  type Version,
} from "./store.js";

function validate(scene: Scene, rules: Version["rules"]) {
  const issues = validateProjectScene(scene, rules);
  if (issues.length) throw new Refusal(issues, "needs_input");
}
async function run(c: Command, root: string, dir: string, warnings: string[], signal?: AbortSignal): Promise<Receipt> {
  const q = c.request;
  const rel = (p: string) => path.relative(root, p).replaceAll("\\", "/");
  const receipt = (v: Version): Receipt => ({
    type: "version",
    version: v.version,
    sceneHash: v.sceneHash,
    frames: normalizeScene(v.scene).outputTotalFrames,
    scenePath: rel(path.join(dir, v.version + ".json")),
    ...(v.parent ? { parent: v.parent } : {}),
  });
  if (q.action === "check") return { type: "capabilities", available: await capabilities(q.needs) };
  if (q.action === "restore") {
    if ((await readdir(dir)).some((x) => x.endsWith(".json") && !x.startsWith("receipt.")))
      deny("CONFLICT", "restore", "empty project", c.project);
    const restored = await restore(root, dir, await local(root, q.directory));
    warnings.push("Review and approve again after transfer.");
    return receipt(restored);
  }
  const base = path.join(dir, q.version);
  if (q.action === "concept" || q.action === "derive") {
    if (await exists(base + ".json")) deny("DUPLICATE", "version", "unused", q.version);
    let scene: Scene, rules: Version["rules"];
    if (q.action === "derive") {
      const parent = await load(root, dir, q.parent);
      ({ scene, rules } = edit(parent.v.scene, parent.v.rules, q));
      validate(scene, rules);
      await enforce(parent.scene, (await resolveFiles(root, scene)).resolved, q.allow);
    } else {
      rules = q.rules;
      if (q.plan.mode === "scene") scene = q.plan.scene;
      else {
        const { resolved, files } = await resolveFiles(root, q.plan.brief, true);
        const generated = await fromBrief(resolved, rules);
        const names = new Map(Object.keys(files).map((k) => [path.resolve(root, k), k]));
        scene = JSON.parse(JSON.stringify(generated, (k, v) => (k === "path" ? (names.get(v) ?? v) : v)));
      }
    }
    validate(scene, rules);
    const { files } = await resolveFiles(root, scene);
    const data = {
      version: q.version,
      scene,
      rules,
      files,
      build: (await getBuildInfo()).fingerprint,
      source: q,
      ...(q.action === "derive" ? { parent: q.parent } : {}),
    };
    const v = { ...data, sceneHash: fingerprint(data) };
    signal?.throwIfAborted();
    await save(base + ".json", v);
    return receipt(v);
  }
  const { v, scene } = await load(root, dir, q.version);
  validate(scene, v.rules);
  if (q.action === "bundle") {
    await bundle(root, dir, q.version, await local(root, q.directory));
    return { type: "bundle", version: q.version, manifestPath: q.directory + "/manifest.json" };
  }
  const sheet = base + ".png",
    reviewFile = base + ".review.json",
    confirmed = base + ".confirmed.json";
  const hasMoments = scene.recordings?.some((r) => r.moments?.length);
  const reviewHash = async () => digest([c.project, v.version, v.sceneHash, await sha(sheet)]);
  if (q.action === "inspect") {
    if (!hasMoments) deny("UNSUPPORTED", "inspect", "recording with moments", "use render preview");
    const report = await reviewMoments({ scene, outputPath: sheet, overwrite: true });
    const result = {
      type: "review" as const,
      version: q.version,
      sheet: rel(sheet),
      reviewHash: await reviewHash(),
      issues: report.issues
        .filter((x) => x.code !== "RECORDING_NOT_CONFIRMED")
        .map((x) => problem("UI_HIDDEN", x.momentId ?? x.code, x.threshold, x.measuredValue, x.suggestedFix)),
    };
    if (await exists(reviewFile)) await rm(reviewFile);
    await save(reviewFile, result);
    return result;
  }
  if (q.action === "confirm") {
    if (!(await exists(reviewFile))) deny("REVIEW_REQUIRED", "inspect", "review sheet", null);
    const review = await json(reviewFile);
    if (q.reviewHash !== review.reviewHash || q.reviewHash !== (await reviewHash()) || review.issues.length)
      deny("REVIEW_REQUIRED", "reviewHash", "current review without issues", review.issues);
    await confirmRecordings(scene);
    await save(confirmed, { reviewHash: q.reviewHash });
    return review;
  }
  let ready = scene;
  if (hasMoments) {
    if ((await exists(confirmed)) && (await json(confirmed)).reviewHash === (await reviewHash()))
      ready = await confirmRecordings(scene);
    else if (q.action === "approve" || q.quality === "final")
      deny("REVIEW_REQUIRED", "moments", "inspect and confirm", null);
    else warnings.push("Recording moments have not been confirmed.");
  }
  if (q.action === "approve") {
    if (q.sceneHash !== v.sceneHash) deny("CONFLICT", "sceneHash", v.sceneHash, q.sceneHash);
    const approvalPath = base + ".approval.json";
    await save(approvalPath, await approveScene(ready));
    return { type: "approval", version: q.version, sceneHash: q.sceneHash, approvalPath: rel(approvalPath) };
  }
  return render(root, ready, v.rules.output, q, warnings, signal);
}

export const project: ProjectAPI = {
  async execute(input, options): Promise<Result> {
    const start = performance.now(),
      warnings: string[] = [];
    const requestId = id.safeParse(input?.requestId).data ?? "invalid";
    const meta = () => ({ requestId, warnings, elapsedMs: Math.round(performance.now() - start) });
    let lock: string | undefined,
      parsed = false;
    try {
      const c = parseCommand(input);
      parsed = true;
      options.signal?.throwIfAborted();
      const root = await realpath(options.root);
      const home = path.join(root, ".project"),
        dir = path.join(home, c.project);
      for (const folder of [home, dir]) {
        const stat = await exists(folder);
        if (stat && !stat.isDirectory()) deny("INVALID_INPUT", "root", "directory", folder);
        await mkdir(folder, { recursive: true });
      }
      const mutex = path.join(dir, ".lock");
      try {
        await mkdir(mutex);
      } catch {
        deny("CONFLICT", "lock", "idle project", c.project);
      }
      lock = mutex;
      const file = path.join(dir, "receipt." + requestId + ".json");
      if (await exists(file)) {
        const prev = await json(file);
        if (prev.hash !== digest(c)) deny("CONFLICT", "requestId", "identical request", requestId);
        const r: Receipt = prev.result;
        if (r.type === "artifact" && (await sha(await local(root, r.path))) !== r.sha256)
          deny("ASSET_CHANGED", "artifact", r.sha256, null);
        if ("version" in r) await load(root, dir, r.version);
        return { ...meta(), warnings: prev.warnings, status: "ok", result: r };
      }
      const result = await run(c, root, dir, warnings, options.signal);
      if (result.type !== "capabilities") await save(file, { hash: digest(c), result, warnings });
      return { ...meta(), status: "ok", result };
    } catch (e) {
      if (e instanceof Refusal)
        return {
          ...meta(),
          status: e.status,
          problems: e.problems as [(typeof e.problems)[number], ...typeof e.problems],
        };
      const invalid = !parsed || e instanceof SyntaxError || (e as Error)?.name === "ZodError";
      return {
        ...meta(),
        status: invalid ? "blocked" : "failed",
        problems: [
          problem(
            invalid ? "INVALID_INPUT" : "RENDER_FAILED",
            "request",
            "valid project request",
            String(e).slice(0, 1500),
            "Inspect the error and retry with a new requestId.",
          ),
        ],
      };
    } finally {
      if (lock) await rm(lock, { recursive: true, force: true });
    }
  },
};
