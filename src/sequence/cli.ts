import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { sequenceSchema } from "./schema.js";
import { renderSequence } from "./render.js";
import { auditRender, validateSequence } from "./audit.js";
import { openSequence, saveSequence } from "./project.js";
import { previewSequence, reviewVideo } from "./review.js";
import { mergeFindings, verifyDelivery, writeReceipt } from "./delivery.js";
import { inspectOutput } from "./quality.js";
import { deliverSequence } from "./agent.js";
export async function sequenceCLI(args: string[]) {
  const {
    values,
    positionals: [op, source, target, ...extra],
  } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      cache: { type: "string" },
      "cut-cache-mib": { type: "string" },
      workers: { type: "string" },
      brief: { type: "string" },
      frame: { type: "string" },
      frames: { type: "string" },
      video: { type: "string" },
      parent: { type: "string" },
      allow: { type: "string", multiple: true },
      quality: { type: "string" },
      bundle: { type: "boolean" },
      technical: { type: "boolean" },
      deep: { type: "boolean" },
      "copy-only": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const usage =
    "sequence validate|render|audit|bundle|preview|review|deliver <scene.json or bundle folder> [output] [--cache dir] [--cut-cache-mib N] [--workers N] [--brief file.json] [--frame N | --frames N,N] [--video file] [--parent manifest --allow shot --copy-only] [--bundle] [--deep | --quality file] [--technical]";
  if (values.help || op === "--help" || !op) {
    console.log(usage);
    return;
  }
  if (
    !source ||
    extra.length ||
    !["validate", "render", "audit", "bundle", "preview", "review", "deliver"].includes(op)
  )
    throw Error(usage);
  const root = path.dirname(path.resolve(source));
  const scene = (await stat(source)).isDirectory()
    ? await openSequence(source)
    : sequenceSchema.parse(JSON.parse(await readFile(source, "utf8")));
  const brief = values.brief ? JSON.parse(await readFile(values.brief, "utf8")) : undefined;
  function print(data: unknown) {
    console.log(JSON.stringify(data, null, 2));
  }
  const opts = {
    scene,
    root,
    brief,
    ...(values["cut-cache-mib"] !== undefined ? { cutCacheBytes: Number(values["cut-cache-mib"]) * 1048576 } : {}),
    ...(values.cache ? { cacheDir: values.cache } : {}),
    ...(values.workers ? { workers: Number(values.workers) } : {}),
    copyOnly: !!values["copy-only"],
    ...(values.parent ? { parent: values.parent } : {}),
    ...(values.allow ? { allowedShots: values.allow } : {}),
  };
  const quality = values.quality ? JSON.parse(await readFile(values.quality, "utf8")) : values.deep ? {} : undefined;
  const frames = values.frames?.split(",").map((f) => (f.trim() ? Number(f) : NaN));
  if ((values.parent || values.allow || values["copy-only"]) && !["deliver", "audit", "render"].includes(op))
    throw Error("Edit scope requires deliver, render or audit");
  if (quality && !["audit", "deliver"].includes(op)) throw Error("Use --quality or --deep with audit or deliver");
  if (values.frame !== undefined && values.frames !== undefined) throw Error("Choose --frame or --frames");
  if (op === "validate") {
    const report = await validateSequence(scene, root, brief);
    print(report);
    if (report.issues.some((i) => i.level === "error")) process.exitCode = 1;
    return;
  }
  if (!target) throw Error(usage);
  if (op === "audit") {
    if (values.technical && (values.allow || values.parent || values["copy-only"]))
      throw Error("Scope checks require a manifest");
    const report = values.technical
      ? { ...(await auditRender(scene, path.resolve(target), brief)), status: "UNVERIFIED" }
      : await verifyDelivery(scene, target, opts);
    const analysis = quality ? await inspectOutput(scene, target, quality) : undefined;
    if (analysis) report.issues = mergeFindings(report.issues, analysis.issues);
    if (report.issues.some((i) => i.level === "error")) report.status = "FAIL";
    else if (report.status === "PASS" && report.issues.length) report.status = "WARN";
    print({ ...report, analysis });
    if (report.status === "FAIL" || (!values.technical && report.status === "UNVERIFIED")) process.exitCode = 1;
    return;
  }
  if (op === "bundle") {
    print(await saveSequence(scene, target, root));
    return;
  }
  if (op === "preview") {
    print(await previewSequence(scene, target, frames ?? [Number(values.frame ?? 0)], root));
    return;
  }
  if (op === "review") {
    if (!values.video) throw Error("review needs --video MP4");
    print(await reviewVideo(scene, values.video, target, frames));
    return;
  }
  if (op === "deliver") {
    const r = await deliverSequence({
      ...opts,
      directory: target,
      quality,
      bundle: !!values.bundle,
      ...(frames ? { frames } : {}),
    });
    print(r);
    if (r.status === "FAIL") process.exitCode = 1;
    return;
  }
  const result = await renderSequence({ ...opts, outputPath: target });
  await writeReceipt(target + ".manifest.json", result.receipt);
  print(result);
}
