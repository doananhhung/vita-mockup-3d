import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { renderSequence, type SequenceOptions } from "./render.js";
import { mergeFindings, writeReceipt } from "./delivery.js";
import { inspectOutput, type QualityPolicy } from "./quality.js";
import { reviewVideo } from "./review.js";
import { saveSequence, digest } from "./project.js";
import { validateSequence } from "./audit.js";
import { withCancel, throwIfCancelled } from "../cancel.js";
export type DeliverOptions = Omit<SequenceOptions, "overwrite" | "outputPath"> & {
  directory: string;
  quality?: QualityPolicy;
  bundle?: boolean;
  frames?: number[];
};
export function deliverSequence(options: DeliverOptions) {
  return withCancel(options.signal, async () => {
    const { directory, scene, root, brief, quality, bundle, frames, ...rest } = options;
    const file = (name: string) => path.join(path.resolve(directory), name);
    const t = performance.now();
    // Rendering reports the popouts itself, and unchanged cuts come from the cache.
    const pre = await validateSequence(scene, root, brief, false);
    if (pre.issues.some((i) => i.level === "error")) throw Error(JSON.stringify(pre.issues));
    throwIfCancelled();
    await mkdir(directory);
    const validated = performance.now();
    const outputPath = file("video.mp4");
    const r = await renderSequence({
      ...rest,
      scene,
      outputPath,
      ...(root ? { root } : {}),
      ...(brief ? { brief } : {}),
    });
    const rendered = performance.now();
    const analysis = quality ? await inspectOutput(scene, outputPath, quality) : undefined;
    const review = await reviewVideo(scene, outputPath, file("review.png"), frames);
    const issues = mergeFindings(pre.issues, r.audit.issues, analysis?.issues ?? []);
    if (bundle) {
      const project = await saveSequence(scene, file("project"), root);
      const sources = [...new Set(Object.values(project.files))].sort();
      if (JSON.stringify(sources) !== JSON.stringify(r.receipt.sourceHashes))
        throw Error("Source changed during export");
    }
    if ((await digest(outputPath)) !== r.receipt.output) throw Error("Output changed during review");
    throwIfCancelled();
    const status = issues.some((i) => i.level === "error") ? "FAIL" : issues.length ? "WARN" : "PASS";
    const report = {
      status,
      outputPath,
      issues,
      review,
      cuts: r.cuts,
      cache: { encodedBytes: r.cacheBytes, geometryBytes: r.geometryBytes },
      changed: r.changed,
      analysis,
      frames: r.audit.frames,
      build: r.build,
      ms: { validation: validated - t, render: rendered - validated, review: performance.now() - rendered },
    };
    await writeReceipt(outputPath + ".manifest.json", { ...r.receipt, findings: issues });
    await writeFile(file("report.json"), JSON.stringify(report, null, 2), { flag: "wx" });
    return report;
  });
}
