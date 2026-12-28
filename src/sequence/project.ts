import { checkBands } from "./composition.js";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { ffprobe } from "../media/ffmpeg.js";
import { throwIfCancelled } from "../cancel.js";
import { getBuildInfo } from "../build-info.js";
import { sequenceSchema, type Sequence, type Cut } from "./schema.js";

export async function digest(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) {
    throwIfCancelled();
    hash.update(chunk);
  }
  return hash.digest("hex");
}
export function media(c: Cut) {
  return c.kind === "device" ? c.screenSegment : c.kind === "footage" ? c.footage : undefined;
}
export function assets(s: Sequence) {
  const refs: { path: string }[] = [];
  for (const shot of s.shots) {
    const m = media(shot);
    if (m) refs.push(m);
    if (shot.kind === "graphic")
      for (const o of shot.overlays) {
        if (o.imagePath)
          refs.push({
            get path() {
              return o.imagePath!;
            },
            set path(v: string) {
              o.imagePath = v;
            },
          });
        if (o.fontPath)
          refs.push({
            get path() {
              return o.fontPath!;
            },
            set path(v: string) {
              o.fontPath = v;
            },
          });
      }
    if (shot.kind !== "footage" && shot.background?.type === "image") refs.push(shot.background);
  }
  if (s.background.type === "image") refs.push(s.background);
  return refs;
}
interface Stream {
  codec_type: string;
  codec_name: string;
  duration?: string;
  width: number;
  height: number;
  pix_fmt: string;
  color_space?: string;
  color_range?: string;
  color_transfer?: string;
  color_primaries?: string;
  sample_rate?: string;
  channels?: number;
  start_time?: string;
  nb_read_frames?: string;
  avg_frame_rate: string;
}
export async function probe(file: string, count = false) {
  const data = (await ffprobe([...(count ? ["-count_frames"] : []), "-show_streams", "-show_format", file])) as {
    streams: Stream[];
    format: { duration?: string };
  };
  const v = data.streams.find((s) => s.codec_type === "video");
  if (!v) throw Error("Missing video stream: " + file);
  return {
    v,
    a: data.streams.find((s) => s.codec_type === "audio"),
    duration: Number(v.duration ?? data.format.duration),
  };
}
export interface Finding {
  level: "error" | "warning";
  code: string;
  message: string;
  shot?: string;
}
export async function prepare(input: unknown, root: string) {
  const s = sequenceSchema.parse(input),
    issues: Finding[] = [];
  const hashes = new Map<string, string>(),
    probes = new Map<string, Awaited<ReturnType<typeof probe>>>();
  const matrices = new Map<string, string>();
  for (const ref of assets(s)) {
    const file = path.resolve(root, ref.path);
    if (!hashes.has(file)) {
      if (!(await stat(file)).isFile()) throw Error("Not a media file: " + file);
      hashes.set(file, await digest(file));
    }
    ref.path = file;
  }
  for (const shot of s.shots) {
    throwIfCancelled();
    const m = media(shot);
    if (!m) continue;
    if (!probes.has(m.path)) probes.set(m.path, await probe(m.path));
    const { v, a, duration } = probes.get(m.path)!;
    const end = m.startSec + shot.durationSec * m.playbackRate;
    if (!Number.isFinite(duration) || end > duration + 0.001)
      throw Error(shot.id + ": source too short or duration unknown");
    // Resolve the implicit trim before passing the clip to the scene renderer.
    m.endSec ??= end;
    if (m.keepAudio && !a) throw Error(shot.id + ": requested audio missing");
    if (
      ![undefined, "unknown", "bt709", "bt470bg", "smpte170m"].includes(v.color_space) ||
      ![undefined, "unknown", "bt709", "smpte170m", "iec61966-2-1"].includes(v.color_transfer) ||
      ![undefined, "unknown", "bt709", "smpte170m", "bt470bg"].includes(v.color_primaries)
    )
      throw Error(shot.id + ": convert to SDR first");
    const tagged = v.color_space && v.color_space !== "unknown";
    const matrix =
      m.matrix !== "auto"
        ? m.matrix
        : tagged
          ? v.color_space === "bt709"
            ? "bt709"
            : "bt601"
          : Math.max(v.width, v.height) >= 1280 && v.codec_name !== "vp8"
            ? "bt709"
            : "bt601";
    if (!tagged && m.matrix === "auto")
      issues.push({
        level: "warning",
        shot: shot.id,
        code: "ASSUMED_MATRIX",
        message: "Check source colours. Assumed " + matrix,
      });
    if (matrices.has(m.path) && matrices.get(m.path) !== matrix)
      throw Error("Conflicting color matrices for " + m.path);
    matrices.set(m.path, matrix);
    m.matrix = matrix;
    if (m.fit === "cover")
      issues.push({
        level: "warning",
        shot: shot.id,
        code: "CHECK_CROP",
        message: "Check that cover preserves the intended UI.",
      });
  }
  await checkBands(s, issues);
  return { s, hashes, issues, probes };
}

export async function saveSequence(input: unknown, folder: string, root = process.cwd()) {
  const { s, hashes } = await prepare(input, root);
  await mkdir(folder);
  await mkdir(path.join(folder, "assets"));
  const files: Record<string, string> = {};
  for (const ref of assets(s)) {
    const hash = hashes.get(ref.path)!;
    const ext = path.extname(ref.path).toLowerCase();
    if (!/^\.[a-z0-9]{1,10}$/.test(ext)) throw Error("Expected a file extension");
    const name = "assets/" + hash + ext;
    if (!files[name]) {
      const dst = path.join(folder, name);
      await copyFile(ref.path, dst);
      if ((await digest(dst)) !== hash) throw Error("Source changed during handoff");
      files[name] = hash;
    }
    ref.path = name;
  }
  const manifest = { build: await getBuildInfo(), files, scene: s };
  await writeFile(path.join(folder, "sequence.json"), JSON.stringify(manifest, null, 2), { flag: "wx" });
  return manifest;
}
export async function openSequence(folder: string) {
  const root = await realpath(folder);
  const manifest = JSON.parse(await readFile(path.join(root, "sequence.json"), "utf8"));
  if (manifest.build?.fingerprint !== (await getBuildInfo()).fingerprint)
    throw Error("Different renderer build. Open with the original package.");
  const scene = sequenceSchema.parse(manifest.scene);
  for (const ref of assets(scene)) {
    const key = ref.path;
    if (!/^assets\/[a-f0-9]{64}\.[a-z0-9]{1,10}$/.test(key)) throw Error("Invalid asset name");
    const file = await realpath(path.join(root, key));
    if (path.relative(root, file).replaceAll("\\", "/") !== key || (await digest(file)) !== manifest.files[key])
      throw Error("Missing or changed asset: " + key);
    ref.path = file;
  }
  return scene;
}
