// Child process for failure tests. Reads a job file, renders, prints one JSON line, and must then
// exit on its own. `failAtRead` throws inside the composite loop; `killAtRead` kills the FFmpeg
// children there instead, as if the encoder had died. `breakOutput` makes the encoder write something
// else than asked while still succeeding, and `breakDecode` makes the screen decoder fail. `shortBody`
// hands Pass 2 a truncated body buffer, which makes the Wasm compositor trap.
import childProcess from "node:child_process";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { Pass1Cache, renderContactSheet, renderPreview, renderVideo } from "../../dist/index.js";
import { ffmpegChildren } from "../helpers.mjs";

const job = JSON.parse(readFileSync(process.argv[2], "utf8"));
let failedAt = null;

// Extra output options, inserted before the output path.
const EXTRA = {
  "fewer frames": ["-vf", "select='lt(n,5)'", "-fps_mode", "passthrough"],
  "other frame rate": ["-vf", "setpts=2*PTS", "-fps_mode", "passthrough"],
  "other size": ["-vf", "scale=10:10"],
};
if (job.breakOutput || job.breakDecode) {
  const spawn = childProcess.spawn;
  childProcess.spawn = (command, args, options) => {
    const encodes = args.includes("pipe:0") && command === "ffmpeg";
    const decodesScreen = command === "ffmpeg" && args.at(-1) === "pipe:1" && args.includes("rawvideo");
    if (job.breakOutput && encodes) args = [...args.slice(0, -1), ...EXTRA[job.breakOutput], args.at(-1)];
    if (job.breakDecode && decodesScreen) args = args.map((arg, i) => (args[i - 1] === "-vf" ? "no_such_filter" : arg));
    return spawn(command, args, options);
  };
  syncBuiltinESMExports();
}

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

class ShortBodyCache extends Pass1Cache {
  async get(key, index) {
    const hit = await super.get(key, index);
    if (hit) hit.frame.bodyRgba = hit.frame.bodyRgba.subarray(0, 400);
    return hit;
  }
}

const options = { ...job.options };
if (job.shortBody) options.cache = new ShortBodyCache(options.cacheDir, 1 << 26, 1 << 26);
if (job.failAtRead || job.killAtRead) options.cache = new InjectingCache(options.cacheDir, 1 << 26, 1 << 26);
const start = performance.now();
const report = { ok: true };
try {
  const renders = { preview: renderPreview, "contact-sheet": renderContactSheet };
  report.result = await (renders[job.kind] ?? renderVideo)(options);
} catch (err) {
  report.ok = false;
  report.message = err?.message ?? String(err); // Wasm can throw a bare string
}
report.msAfterFailure = performance.now() - (failedAt ?? start);
report.ffmpegChildren = ffmpegChildren();
console.log(JSON.stringify(report));
