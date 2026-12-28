import fs from "node:fs";
import path from "node:path";
import { execFileSync as exec } from "node:child_process";
import {
  optionsSchema,
  showcaseSchema,
  type ShowcaseOptions,
  type ShowcaseInput,
} from "./schema.js";
import { validateSceneAny, type SceneConfigV2 } from "../scene/schema.js";
import { renderVideo, listDevices } from "../render/renderer.js";
import { follow } from "./follow.mjs";
import { sceneFor } from "./scene.mjs";
import { openCardCheck, type Inset } from "../render/card-check.js";
import { describeMiss, type LiveCard } from "../sequence/popout.js";
import { ClipCache, digest, fingerprint, hashFile } from "./cache.js";

type Code =
  | "CONFIG"
  | "SOURCE"
  | "LAYOUT"
  | "CARD"
  | "DEPENDENCY"
  | "OUTPUT"
  | "RENDER"
  | "VERIFY";
/** One card that cannot be drawn. Frames count from the start of the shot. */
export interface CardIssue {
  shot: string;
  frame: number;
  timeSec: number;
  reason: string;
  at?: string;
  measured?: number;
  limit?: number;
  message: string;
  /** Changes of `shot.card` that passed the same check, or missing if none was found. */
  suggestion?: { region?: number[]; width?: number; track?: { time: number; rect: number[] }[] };
}
class CardError extends Error {
  constructor(public readonly issues: CardIssue[]) {
    super(
      issues
        .map(
          (i) =>
            i.message +
            (i.suggestion
              ? " Checked change: in shot \"" + i.shot + "\" set card " +
                Object.entries(i.suggestion)
                  .map(([k, v]) => (k === "track" ? "track as in issues[].suggestion" : k + " to " + JSON.stringify(v)))
                  .join(" and ") + "."
              : " No checked change of the region was found. Change the camera pose, phone scale, card interval or safe area of this shot."),
        )
        .join("\n") +
        "\nChange only the shots named here. If the same shot fails for the same reason twice, change the approach or tell the user. Do not replace what they asked to highlight.",
    );
  }
}
export class ShowcaseError extends Error {
  /** Every failing card, if `code` is CARD. */
  readonly issues?: CardIssue[];
  constructor(
    public readonly code: Code,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "ShowcaseError";
    if (cause instanceof CardError) this.issues = cause.issues;
  }
}
export interface ShowcaseResult {
  mode: "check" | "preview" | "render";
  directory: string;
  count: number;
  ms: number;
  warnings: string[];
  stats: { shot: string; reuse: boolean; ms: number }[];
  video?: string;
  sheet?: string;
}
type Draft = ReturnType<typeof showcaseSchema.parse>;
type Card = NonNullable<Draft["shots"][number]["card"]>;
/** The fields of the card, as the user wrote it, that a repair changes. */
function repaired(card: Card, inset: Inset, width?: number) {
  const round = (v: number) => Math.round(v * 1e4) / 1e4;
  const cut = ([x, y, w, h]: Card["region"]): Card["region"] => [
    round(x + inset[0]),
    round(y + inset[1]),
    round(w - inset[0] - inset[2]),
    round(h - inset[1] - inset[3]),
  ];
  const moved = inset.some(Boolean);
  return {
    ...(moved ? { region: cut(card.region) } : {}),
    ...(moved && card.track ? { track: card.track.map((p) => ({ ...p, rect: cut(p.rect) })) } : {}),
    ...(width === undefined ? {} : { width }),
  };
}
/** Checks every card before any video is drawn, and tries out a repair of each that fails. */
async function checkCards(
  draft: Draft,
  scene: SceneConfigV2,
  highlights: Record<string, LiveCard>,
  replan: (d: Draft) => Record<string, LiveCard>,
) {
  const issues: CardIssue[] = [];
  for (const sh of scene.shots) {
    const card = highlights[sh.id];
    if (!card) continue;
    const checker = await openCardCheck({ ...scene, shots: [sh] });
    try {
      const { first } = checker.check(card, true);
      if (!first) continue;
      const { frame, timeSec, miss } = first;
      const { state, ...detail } = miss;
      const issue: CardIssue = {
        shot: sh.id,
        frame,
        timeSec: Number(timeSec.toFixed(3)),
        ...detail,
        message: 'Shot "' + sh.id + '", frame ' + frame + " (" + timeSec.toFixed(2) + " s): " + describeMiss(miss) + ".",
      };
      const fix = checker.repair(card);
      if (fix) {
        // A changed region is tracked and placed anew, so the repair counts only if that passes too.
        const trial = structuredClone(draft);
        const own = trial.shots.find((s) => s.id === sh.id)!;
        const suggestion = repaired(own.card!, fix.inset, fix.width);
        Object.assign(own.card!, suggestion);
        trial.shots = [own];
        try {
          if (!checker.check(replan(trial)[sh.id]!, true).first) issue.suggestion = suggestion;
        } catch {
          // Without a repair the issue still names the cause.
        }
      }
      issues.push(issue);
    } finally {
      checker.close();
    }
  }
  if (issues.length) throw new CardError(issues);
}
export async function renderShowcase(
  input: ShowcaseInput,
  options: ShowcaseOptions,
): Promise<ShowcaseResult> {
  const begin = performance.now();
  let stage: Code = "CONFIG",
    temp: string | undefined;
  try {
    const opt = optionsSchema.parse(options),
      draft = showcaseSchema.parse(input);
    if (
      draft.deviceId &&
      !(await listDevices()).some((d) => d.deviceId === draft.deviceId)
    )
      throw Error("Unknown device. Run vita-mockup-3d devices.");
    stage = "DEPENDENCY";
    const { plan } = await import("./planner.mjs");
    const tool = exec("ffmpeg", ["-version"], { encoding: "utf8" });
    exec("ffprobe", ["-version"]);
    stage = "SOURCE";
    draft.source = path.resolve(opt.baseDir ?? ".", draft.source);
    if (!fs.statSync(draft.source).isFile())
      throw Error("Expected a local recording");
    // Tracking replaces fields of the draft. Repairs start from the original.
    const original = structuredClone(draft);
    const { report, warnings } = follow(draft);
    stage = "LAYOUT";
    const { spec, highlights, summary, workers } = plan(draft);
    const scene = validateSceneAny(sceneFor(spec));
    if (scene.schemaVersion !== "2.0") throw Error("Expected multi-shot scene");
    const cards = () =>
      checkCards(original, scene, highlights, (d) => {
        follow(d);
        return plan(d).highlights;
      });
    if (opt.mode === "check") {
      stage = "CARD";
      await cards();
    }
    stage = "OUTPUT";
    const root = path.resolve(opt.outputDir);
    fs.mkdirSync(root, { recursive: true });
    temp = fs.mkdtempSync(path.join(root, ".building-"));
    const directory = path.join(
      root,
      "showcase-" + path.basename(temp).slice(-6),
    );
    const n = path.join(temp, "result");
    const write = (suffix: string, value: unknown) =>
      fs.writeFileSync(
        n + "." + suffix + ".json",
        JSON.stringify(value, null, 2),
      );
    write("input", input);
    write("resolved", draft);
    write("plan", { highlights, summary, workers, report });
    write("scene", scene);
    const result: ShowcaseResult = {
      mode: opt.mode,
      directory,
      count: 0,
      ms: 0,
      warnings,
      stats: [],
    };
    if (opt.mode !== "check") {
      stage = "RENDER";
      const cache = new ClipCache(
        path.resolve(opt.cacheDir ?? path.join(root, ".cache"), "showcase-v1"),
        opt.cacheMiB * 1048576,
        warnings,
      );
      const stamp = opt.cacheMiB
        ? [await hashFile(draft.source), await fingerprint(), tool]
        : [];
      const list = scene.shots
        .map((sh, i) => ({ sh, i }))
        .filter(({ sh }) => opt.mode === "render" || highlights[sh.id]);
      if (!list.length) list.push({ sh: scene.shots[0]!, i: 0 });
      const files: string[] = [];
      const scratch = path.join(temp, "geometry");
      for (const { sh, i } of list) {
        const start = performance.now(),
          one = { ...scene, shots: [sh] },
          card = highlights[sh.id];
        const key = digest(JSON.stringify([...stamp, one, card]));
        const clip = "clip" + i + ".mp4",
          outputPath = path.join(temp, clip);
        const reuse = await cache.restore(key, outputPath);
        if (!reuse) {
          const r = await renderVideo({
            scene: one,
            outputPath,
            cacheDir: scratch,
            ...(card ? { highlights: { [sh.id]: card } } : {}),
            runtime: { workerCount: workers, enableStep2Cache: false },
          }).catch(async (e: unknown) => {
            // A worker sends only text. The check finds every failing card and its repair.
            if (card && e instanceof Error && e.message.includes("Card cannot be drawn")) await cards();
            throw e;
          });
          warnings.push(...r.warnings);
          await cache.store(key, outputPath);
          cache.trim();
        }
        files.push("file '" + clip + "'");
        result.stats.push({
          shot: sh.id,
          reuse,
          ms: Math.round(performance.now() - start),
        });
      }
      fs.writeFileSync(n + ".list", files.join("\n") + "\n");
      exec("ffmpeg", [
        "-nostdin",
        "-v",
        "error",
        "-f",
        "concat",
        "-safe",
        "1",
        "-i",
        n + ".list",
        "-c",
        "copy",
        n + ".base.mp4",
      ]);
      const subset = list.map(({ i }) => spec.shots[i]);
      const { compose } = await import("./graphics.mjs");
      await compose(n, { ...spec, shots: subset });
      stage = "VERIFY";
      const count = Number(
        exec("ffprobe", [
          "-v",
          "error",
          "-count_frames",
          "-select_streams",
          "v:0",
          "-show_entries",
          "stream=nb_read_frames",
          "-of",
          "csv=p=0",
          n + ".mp4",
        ]),
      );
      let expected = 0;
      const marks: string[] = [];
      for (const s of subset) {
        for (const f of [0.1, 0.5, 0.9])
          marks.push("eq(n," + (expected + Math.floor(f * s.frames)) + ")");
        expected += s.frames;
      }
      if (count !== expected)
        throw Error("Frame count " + count + " expected " + expected);
      exec("ffmpeg", [
        "-nostdin",
        "-v",
        "error",
        "-i",
        n + ".mp4",
        "-vf",
        "select='" + marks.join("+") + "',scale=240:-2,tile=3x" + subset.length,
        "-frames:v",
        "1",
        n + ".jpg",
      ]);
      result.count = count;
      result.video = path.join(directory, "result.mp4");
      result.sheet = path.join(directory, "result.jpg");
      stage = "OUTPUT";
      for (const { i } of list)
        fs.unlinkSync(path.join(temp, "clip" + i + ".mp4"));
      fs.unlinkSync(n + ".list");
      fs.unlinkSync(n + ".base.mp4");
      fs.rmSync(scratch, { recursive: true, force: true });
    }
    result.ms = Math.round(performance.now() - begin);
    write("receipt", result);
    fs.renameSync(temp, directory);
    temp = undefined;
    return result;
  } catch (e) {
    throw new ShowcaseError(e instanceof CardError ? "CARD" : stage, e);
  } finally {
    if (temp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}
