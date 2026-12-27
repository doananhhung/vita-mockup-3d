import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { sequenceSchema } from "./schema.js";
import { renderSequence } from "./render.js";
import { auditRender, validateSequence } from "./audit.js";
import { openSequence, saveSequence } from "./project.js";
import { runFfmpeg } from "../media/ffmpeg.js";
import { publishOutput } from "../media/publish.js";
import { assets } from "./project.js";

export async function sequenceCLI(args: string[]) {
  const {
    values,
    positionals: [op, source, target, ...extra],
  } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      cache: { type: "string" },
      workers: { type: "string" },
      brief: { type: "string" },
      frame: { type: "string" },
      help: { type: "boolean" },
    },
  });
  const usage =
    "sequence validate|render|audit|bundle|preview <scene.json or bundle folder> [output] [--cache dir] [--workers N] [--brief file.json] [--frame N]";
  if (values.help || op === "--help" || !op) {
    console.log(usage);
    return;
  }
  if (!source || extra.length || !["validate", "render", "audit", "bundle", "preview"].includes(op))
    throw Error(usage);
  const root = path.dirname(path.resolve(source));
  const scene = (await stat(source)).isDirectory()
    ? await openSequence(source)
    : sequenceSchema.parse(JSON.parse(await readFile(source, "utf8")));
  const brief = values.brief ? JSON.parse(await readFile(values.brief, "utf8")) : undefined;
  function print(data: unknown) {
    console.log(JSON.stringify(data, null, 2));
  }
  if (op === "validate" || op === "audit") {
    if (op === "audit" && !target) throw Error(usage);
    const report =
      op === "audit"
        ? await auditRender(scene, path.resolve(target!), brief)
        : await validateSequence(scene, root, brief);
    print(report);
    if (report.issues.some((i) => i.level === "error")) process.exitCode = 1;
    return;
  }
  if (!target) throw Error(usage);
  if (op === "bundle") {
    print(await saveSequence(scene, target, root));
    return;
  }
  const options = {
    scene,
    root,
    brief,
    ...(values.cache ? { cacheDir: values.cache } : {}),
    ...(values.workers ? { workers: Number(values.workers) } : {}),
  };
  if (op === "preview") {
    if (!target.toLowerCase().endsWith(".png")) throw Error("Preview expects a PNG path");
    const report = await validateSequence(scene, root, brief);
    const frame = Number(values.frame ?? 0);
    if (!Number.isInteger(frame) || frame < 0 || frame >= report.frames)
      throw Error("Preview frame outside timeline");
    const { mkdtemp, rm } = await import("node:fs/promises");
    const tmp = await mkdtemp(path.join((await import("node:os")).tmpdir(), "sequence-"));
    try {
      const video = path.join(tmp, "review.mp4");
      await renderSequence({ ...options, outputPath: video });
      await publishOutput(
        target,
        false,
        assets(scene).map((x) => path.resolve(root, x.path)),
        (out) =>
          runFfmpeg(
            ["-v", "error", "-i", video, "-vf", "select=eq(n\\," + frame + ")", "-frames:v", "1", out],
            "export preview",
          ),
      );
      print({ frame, outputPath: target });
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
    return;
  }
  print(await renderSequence({ ...options, outputPath: target }));
}
