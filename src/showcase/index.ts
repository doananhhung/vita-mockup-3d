import fs from "node:fs";
import path from "node:path";
import { execFileSync as exec } from "node:child_process";
import {
  optionsSchema,
  showcaseSchema,
  type ShowcaseOptions,
  type ShowcaseInput,
} from "./schema.js";
import { validateSceneAny } from "../scene/schema.js";
import { renderVideo, listDevices } from "../render/renderer.js";
import { follow } from "./follow.mjs";
import { sceneFor } from "./scene.mjs";
import { ClipCache, digest, fingerprint, hashFile } from "./cache.js";

type Code =
  | "CONFIG"
  | "SOURCE"
  | "LAYOUT"
  | "DEPENDENCY"
  | "OUTPUT"
  | "RENDER"
  | "VERIFY";
export class ShowcaseError extends Error {
  constructor(
    public readonly code: Code,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "ShowcaseError";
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
    const { report, warnings } = follow(draft);
    stage = "LAYOUT";
    const { spec, highlights, summary, workers } = plan(draft);
    const scene = validateSceneAny(sceneFor(spec));
    if (scene.schemaVersion !== "2.0") throw Error("Expected multi-shot scene");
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
    throw new ShowcaseError(stage, e);
  } finally {
    if (temp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}
