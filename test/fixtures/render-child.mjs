// Child process for failure tests. Reads a job file, renders, prints one JSON line, and must then
// exit on its own. `failAtRead` throws inside the composite loop; `killAtRead` kills the FFmpeg
// children there instead, as if the encoder had died.
import { readFileSync } from "node:fs";
import { Pass1Cache, renderPreview, renderVideo } from "../../dist/index.js";
import { ffmpegChildren } from "../helpers.mjs";

const job = JSON.parse(readFileSync(process.argv[2], "utf8"));
let failedAt = null;

class InjectingCache extends Pass1Cache {
  probing = false;
  reads = 0;
  async probe(key, index) {
    this.probing = true;
    try {
      return await super.probe(key, index);
    } finally {
      this.probing = false;
    }
  }
  async get(key, index) {
    if (!this.probing && ++this.reads === (job.failAtRead ?? job.killAtRead)) {
      if (job.killAtRead) for (const pid of ffmpegChildren()) process.kill(pid, "SIGKILL");
      failedAt = performance.now();
      if (job.failAtRead) throw new Error("injected failure");
    }
    return super.get(key, index);
  }
}

const options = { ...job.options };
if (job.failAtRead || job.killAtRead) options.cache = new InjectingCache(options.cacheDir, 1 << 26, 1 << 26);
const start = performance.now();
const report = { ok: true };
try {
  report.result = await (job.kind === "preview" ? renderPreview : renderVideo)(options);
} catch (err) {
  report.ok = false;
  report.message = err.message;
}
report.msAfterFailure = performance.now() - (failedAt ?? start);
report.ffmpegChildren = ffmpegChildren();
console.log(JSON.stringify(report));
