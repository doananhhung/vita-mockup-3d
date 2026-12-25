// Shared helpers for the render tests: synthetic clips, decoding, and child-process rendering.
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const testDir = path.dirname(fileURLToPath(import.meta.url));

/** Creates an empty output folder under test/out (git-ignored). */
export function freshDir(name) {
  const dir = path.join(testDir, "out", name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function ffmpeg(args, input) {
  return execFileSync("ffmpeg", ["-y", "-v", "error", ...args], { input, maxBuffer: 1 << 30 });
}

/**
 * A motionless, exactly frontal phone so screen geometry can be measured in output pixels.
 */
export function frontalScene(extra = {}) {
  const pose = { deviceRotationDeg: [0, 0, 0], cameraPosition: [0, 0, 0.36], cameraTarget: [0, 0, 0] };
  const durationSec = extra.durationSec ?? 1;
  return {
    resolution: { width: 360, height: 640 },
    fps: 10,
    durationSec,
    motion: {
      archetype: "keyframes",
      floatAmplitude: 0,
      keyframes: [
        { timeSec: 0, ...pose },
        { timeSec: durationSec, ...pose },
      ],
    },
    shadow: { mode: "none" },
    glassReflectionIntensity: 0,
    background: { type: "solid", rgb: [40, 40, 200] },
    ...extra,
  };
}

/** Writes raw RGB frames made by `paint(frame, x, y)` through libx264. */
export function makeClip(file, { width, height, fps = 10, frames, paint, args = [] }) {
  const raw = Buffer.alloc(width * height * 3 * frames);
  for (let k = 0, o = 0; k < frames; k++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++, o += 3) raw.set(paint(k, x, y), o);
    }
  }
  ffmpeg(
    ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x${height}`, "-r", String(fps), "-i", "pipe:0",
      "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv444p", ...args, file],
    raw,
  );
  return file;
}

/** All frames of a video or image as RGB24 buffers. */
export function decodeFrames(file, width, height, inputArgs = []) {
  const raw = ffmpeg([...inputArgs, "-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", "-fps_mode", "passthrough", "pipe:1"]);
  const size = width * height * 3;
  assert(raw.length % size === 0, `decoded size does not match ${width}x${height}`);
  return Array.from({ length: raw.length / size }, (_, i) => raw.subarray(i * size, (i + 1) * size));
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function pixel(frame, width, x, y) {
  return [...frame.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)];
}

export function ffprobeJson(file, args = []) {
  const out = execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", ...args, file], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  return JSON.parse(out);
}

/** PIDs of FFmpeg processes whose parent is `pid`. */
export function ffmpegChildren(pid = process.pid) {
  if (process.platform === "win32") {
    const command = `(Get-CimInstance Win32_Process -Filter "Name='ffmpeg.exe' AND ParentProcessId=${pid}").ProcessId`;
    // Absolute path: a test clears PATH.
    const powershell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return execFileSync(powershell, ["-NoProfile", "-Command", command], { encoding: "utf8" })
      .split(/\s+/)
      .filter(Boolean)
      .map(Number);
  }
  return readdirSync("/proc")
    .filter((entry) => /^\d+$/.test(entry))
    .filter((entry) => {
      try {
        const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
        const [name, rest] = [stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")")), stat.slice(stat.lastIndexOf(")") + 2)];
        return name === "ffmpeg" && Number(rest.split(" ")[1]) === pid;
      } catch {
        return false;
      }
    })
    .map(Number);
}

/**
 * Renders in a separate Node process so a crash or hang shows up as a test failure.
 * Resolves with the child's JSON report; rejects when the child crashes or does not exit by itself.
 */
export async function renderInChild(dir, job, env = process.env) {
  const jobFile = path.join(dir, `job-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(jobFile, JSON.stringify(job));
  const { stdout } = await execFileAsync(process.execPath, [path.join(testDir, "fixtures", "render-child.mjs"), jobFile], {
    timeout: 60_000,
    env,
  });
  return JSON.parse(stdout.trim().split("\n").pop());
}

/** A template as its author would complete it: with copy of the same length in place of the bracketed text. */
export function writeCopy(scene) {
  const written = structuredClone(scene);
  for (const overlay of written.overlays ?? []) overlay.text = overlay.text?.replace(/^\s*\[([^[\]]*)\]\s*$/, "$1");
  return written;
}
