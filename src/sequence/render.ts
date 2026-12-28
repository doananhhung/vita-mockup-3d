import { identity, readReceipt, compareCuts } from "./delivery.js";
import path from "node:path";
import { availableParallelism } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile, readFile, stat, rename, readdir, rm, link } from "node:fs/promises";
import { resolveRuntimeConfig } from "../config.js";
import { withCancel, throwIfCancelled } from "../cancel.js";
import { getBuildInfo } from "../build-info.js";
import { publishOutput } from "../media/publish.js";
import { runFfmpeg, openVideoEncodePipe, BT709_FILTER, type VideoEncoderPipe } from "../media/ffmpeg.js";
import { renderSceneVideo, renderVideo, type CutPipeline } from "../render/renderer.js";
import { type SceneConfigV2Input, sceneConfigV2Schema } from "../scene/schema.js";
import { digest, media, prepare, probe } from "./project.js";
import { checkPopout, auditSequence, auditRender, type AuditBrief } from "./audit.js";
import { composeCut, bandOf, laidOut } from "./composition.js";
import { heldFrames, outputFrames } from "./schema.js";
import type { SequenceInput, Cut } from "./schema.js";

export function footageFilters(
  c: Extract<Cut, { kind: "footage" }>,
  width: number,
  height: number,
  fps: number,
  range?: string,
) {
  const m = c.footage,
    v = { color_range: range };
  const cover = m.fit === "cover",
    end = m.startSec + c.durationSec * m.playbackRate;
  const rgb = m.padRgb.map((c) => c.toString(16).padStart(2, "0")).join("");
  const vf = [
    `trim=start=${m.startSec}:end=${end}`,
    `setpts=(PTS-STARTPTS)/${m.playbackRate}`,
    `fps=${fps}`,
    `scale=${width}:${height}:force_original_aspect_ratio=${cover ? "increase" : "decrease"}:force_divisible_by=2:in_color_matrix=${m.matrix}:in_range=${v.color_range === "pc" ? "pc" : "tv"}:out_range=pc:flags=lanczos+accurate_rnd+full_chroma_int`,
    "format=rgb24",
    cover ? `crop=${width}:${height}` : `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:0x${rgb}`,
    "setsar=0",
    "tpad=stop_mode=clone:stop=1",
  ].join(",");
  return vf;
}
export interface SequenceOptions {
  parent?: string;
  allowedShots?: string[];
  copyOnly?: boolean;
  scene: SequenceInput;
  outputPath: string;
  root?: string;
  cacheDir?: string;
  workers?: number;
  /** Budget for encoded cuts, independent of the geometry cache. Zero disables reuse. */
  cutCacheBytes?: number;
  overwrite?: boolean;
  signal?: AbortSignal;
  brief?: AuditBrief;
}
function tempo(rate: number) {
  const filters = [];
  while (rate > 2) {
    filters.push("atempo=2");
    rate /= 2;
  }
  while (rate < 0.5) {
    filters.push("atempo=0.5");
    rate *= 2;
  }
  return [...filters, "atempo=" + rate].join(",");
}
async function trimCache(dir: string, budget: number) {
  const entries = [];
  for (const key of await readdir(dir)) {
    if (!/^[a-f0-9]{64}\.mp4$/.test(key)) continue;
    const file = path.join(dir, key);
    const info = await stat(file).catch(() => null);
    if (info) entries.push({ file, size: info.size, time: info.mtimeMs });
  }
  let total = entries.reduce((n, e) => n + e.size, 0);
  for (const { file, size } of entries.sort((a, b) => a.time - b.time)) {
    if (total <= budget) break;
    await rm(file, { force: true });
    await rm(file + ".sha", { force: true });
    total -= size;
  }
  return total;
}
export function renderSequence(options: SequenceOptions) {
  return withCancel(options.signal, () => run(options));
}
async function run(options: SequenceOptions) {
  const { s, hashes, probes, issues } = await prepare(options.scene, options.root ?? process.cwd());
  const binding = identity(s, hashes);
  const parent = options.parent ? await readReceipt(options.parent) : undefined;
  if ((options.allowedShots || options.copyOnly) && !parent) throw Error("MISSING_PARENT");
  if (parent && parent.build.fingerprint !== (await getBuildInfo()).fingerprint) throw Error("WRONG_BUILD");
  if (options.copyOnly && parent?.layout !== binding.layout) throw Error("NOT_COPY_ONLY");
  const changed = parent ? compareCuts(binding, parent) : undefined;
  if (options.allowedShots && changed?.some((id) => !options.allowedShots!.includes(id)))
    throw Error("UNEXPECTED_EDIT: " + changed.join(", "));
  const report = auditSequence(s, options.brief);
  const errors = report.issues.filter((x) => x.level === "error");
  if (errors.length) throw Error(JSON.stringify(errors));
  const { width, height } = s.resolution,
    { fps } = s;
  const workers = options.workers ?? Math.min(availableParallelism(), 2);
  const budget = options.cutCacheBytes ?? 192 * 1024 * 1024;
  if (!Number.isSafeInteger(budget) || budget < 0 || !Number.isInteger(workers) || workers < 1 || workers > 32)
    throw Error("Invalid cut cache or worker limit");
  const runtime = resolveRuntimeConfig({ workerCount: workers, enableStep2Cache: false });
  const cacheDir = path.resolve(options.cacheDir ?? runtime.cacheDir);
  const dir = path.join(cacheDir, "cuts-v1");
  const output = path.resolve(options.outputPath);
  const relative = path.relative(cacheDir, output);
  if (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..")
    throw Error("Output cannot be inside the cache");
  if (!/\.mp4$/i.test(output)) throw Error("Choose an MP4 outside the cut cache");
  const build = await getBuildInfo();
  const hash = (value: unknown) =>
    createHash("sha256")
      .update(
        JSON.stringify(value, (k, v) => (["path", "imagePath", "fontPath"].includes(k) ? (hashes.get(v) ?? v) : v)),
      )
      .digest("hex");
  const picture = [
    build.fingerprint,
    width,
    height,
    fps,
    runtime.msaaSamples,
    runtime.anisoMaxTaps,
    runtime.maxScreenWidth,
    runtime.glassReflectionIntensity,
    runtime.videoCrf,
    runtime.videoPreset,
  ];
  const base = {
    schemaVersion: "2.0" as const,
    purpose: "device" as const,
    resolution: s.resolution,
    fps,
    deviceId: s.deviceId,
    background: s.background,
  };
  const n = (c: Cut) => Math.round(c.durationSec * fps);
  return publishOutput(output, options.overwrite, [...hashes.keys()], async (tmp) => {
    await mkdir(dir, { recursive: true });
    const scratch = await mkdtemp(path.join(dir, "job-"));
    try {
      const list = await Promise.all(
        s.shots.map(async (c, i) => {
          const m = media(c),
            bg = c.kind === "footage" ? undefined : (c.background ?? s.background);
          if (bg?.type === "transparent") throw Error("MP4 needs an opaque background");
          const identity =
            c.kind === "graphic"
              ? { ...c, background: bg }
              : {
                  ...laidOut(s, c),
                  id: undefined,
                  band: undefined,
                  holdSec: undefined,
                  background: bg,
                  deviceId: c.kind === "device" ? (c.deviceId ?? s.deviceId) : undefined,
                  [c.kind === "device" ? "screenSegment" : "footage"]: { ...m, keepAudio: undefined },
                };
          const key = hash([picture, identity]),
            file = path.join(dir, key + ".mp4");
          const part = path.join(scratch, i + ".mp4");
          let hit = false;
          if (budget) {
            try {
              await link(file, part);
              hit = (await readFile(file + ".sha", "utf8")) === (await digest(part));
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
            }
            if (!hit) await rm(part, { force: true });
          }
          return { c, m, part, file, hit };
        }),
      );
      if (list.some(({ hit, c }) => hit && c.kind === "device")) {
        const prior = parent?.findings?.filter((f) => f.code === "RENDER") ?? [];
        for (const { level, code, message, shot } of prior)
          issues.push({ level, code, message, ...(shot !== undefined ? { shot } : {}) });
        if (!parent || list.some(({ hit, c }) => hit && c.kind === "device" && changed?.includes(c.id)))
          issues.push({
            level: "warning",
            code: "CACHE_REVIEW",
            message: "Review reused device cuts against the source. Earlier render warnings may be unavailable.",
          });
      }
      const popouts: CutPipeline["popouts"] = new Map();
      const planned: SceneConfigV2Input["shots"] = list.map(({ c, hit }, i) => {
        if (hit || c.kind !== "device") return { kind: "graphic", id: c.id, durationSec: c.durationSec };
        const { popout, deviceId, band, holdSec, screenSegment, ...shot } = laidOut(s, c);
        if (popout) popouts.set(i, popout);
        const segment = { ...screenSegment, keepAudio: false };
        const config = deviceId
          ? { devices: [{ id: "display", deviceId, screenSegment: segment }] }
          : { screenSegment: segment };
        return { ...shot, ...config };
      });
      const args: string[] = [],
        filters: string[] = [],
        labels: string[] = [];
      let offset = 0;
      if (report.sound)
        for (const [i, { m, c }] of list.entries()) {
          const count = Math.round(((offset + n(c)) * 48000) / fps) - Math.round((offset * 48000) / fps);
          offset += n(c);
          let layer = "anullsrc=r=48000:cl=stereo";
          if (m?.keepAudio) {
            const input = 1 + args.length / 2;
            args.push("-i", m.path);
            const end = m.startSec + c.durationSec * m.playbackRate;
            layer = `[${input}:a:0]atrim=start=${m.startSec}:end=${end},asetpts=N/SR/TB,aresample=48000,aformat=channel_layouts=stereo,${tempo(m.playbackRate)},apad`;
          }
          filters.push(`${layer},atrim=end_sample=${count},asetpts=N/SR/TB[s${i}]`);
          labels.push(`[s${i}]`);
        }
      if (report.sound) filters.push(labels.join("") + `concat=n=${labels.length}:v=0:a=1,asetpts=N/SR/TB[sound]`);
      async function mux(file: string) {
        const files: string[] = [];
        for (const [i, { c, part }] of list.entries()) {
          const name = i + ".mp4";
          if (!bandOf(c) && !heldFrames(c, fps)) {
            files.push(name);
            continue;
          }
          await composeCut(s, c, part, path.join(scratch, "out" + name));
          files.push("out" + name);
        }
        const manifest = path.join(scratch, "cuts.txt");
        await writeFile(
          manifest,
          list.map(({ c }, i) => `file ${files[i]}\nduration ${(outputFrames(c, fps) / fps).toFixed(9)}`).join("\n") +
            "\n",
        );
        await runFfmpeg(
          [
            "-v",
            "error",
            "-n",
            "-f",
            "concat",
            "-safe",
            "1",
            "-i",
            manifest,
            ...args,
            ...(report.sound
              ? [
                  "-filter_complex",
                  filters.join(";"),
                  "-map",
                  "0:v:0",
                  "-map",
                  "[sound]",
                  "-c:a",
                  "aac",
                  "-b:a",
                  "192k",
                ]
              : ["-map", "0:v:0", "-an"]),
            "-c:v",
            "copy",
            "-movflags",
            "+faststart",
            file,
          ],
          "join sequence",
        );
      }
      let active: VideoEncoderPipe | undefined;
      const pipeline: CutPipeline = {
        outputFrames: report.frames,
        sound: report.sound,
        popouts,
        encoder: (file) => ({
          writeFrame: (buf) => active!.writeFrame(buf),
          finish: () => mux(file),
          abort: async () => active?.abort(),
        }),
        async *stream(i, draw) {
          throwIfCancelled();
          const { c, part, hit, file } = list[i]!;
          let cacheable = true;
          if (hit) return;
          if (c.kind === "device") {
            active = openVideoEncodePipe({
              width,
              height,
              fps,
              crf: runtime.videoCrf,
              preset: runtime.videoPreset,
              outputPath: part,
            });
            let count = 0,
              shown = 0,
              hidden = 0;
            try {
              for await (const frame of draw()) {
                count++;
                if (frame.card) shown++;
                else if (frame.card === false) hidden++;
                yield frame;
              }
              if (count !== n(c)) throw Error("Device frame count mismatch: " + c.id);
              if (c.popout && !shown) {
                // Report every hidden popout at once, not only the first.
                const found = (await Promise.all(s.shots.map((cut) => checkPopout(s, cut)))).flat();
                const hidden = found.filter((f) => f.code === "POPOUT_HIDDEN").map((f) => f.message);
                throw Error(hidden.join("\n") || c.id + ": no visible popout. Check the source rectangle, time range and camera");
              }
              if (hidden) {
                cacheable = false;
                issues.push({
                  level: "warning",
                  shot: c.id,
                  code: "POPOUT_CLIPPED",
                  message: "Skipped " + hidden + " frames outside the visible screen or output",
                });
              }
              await active.finish();
            } finally {
              await active.abort();
              active = undefined;
            }
          } else if (c.kind === "graphic") {
            const { overlays, ...shot } = c;
            const scene = sceneConfigV2Schema.parse({ ...base, shots: [shot], overlays });
            const res = await renderVideo({ scene, outputPath: part, cacheDir, runtime });
            for (const message of res.warnings) issues.push({ shot: c.id, level: "warning", code: "GRAPHIC", message });
          } else {
            const m = c.footage,
              { v } = probes.get(m.path)!;
            const vf = footageFilters(c, width, height, fps, v.color_range) + "," + BT709_FILTER;
            await runFfmpeg(
              [
                "-v",
                "error",
                "-n",
                "-threads",
                String(workers),
                "-filter_threads",
                String(workers),
                "-i",
                m.path,
                "-map",
                "0:v:0",
                "-vf",
                vf,
                "-frames:v",
                String(n(c)),
                "-an",
                "-c:v",
                "libx264",
                "-preset",
                runtime.videoPreset,
                "-crf",
                String(runtime.videoCrf),
                part,
              ],
              "encode " + c.id,
            );
          }
          const { v, a } = await probe(part);
          if (
            a ||
            v.codec_name !== "h264" ||
            Number((v as { nb_frames?: string }).nb_frames) !== n(c) ||
            v.width !== width ||
            v.height !== height ||
            v.pix_fmt !== "yuv420p"
          )
            throw Error("Incompatible video segment: " + c.id);
          if (cacheable && budget && (await stat(part)).size <= budget) {
            const staged = path.join(scratch, randomUUID());
            await link(part, staged);
            await writeFile(staged + ".sha", await digest(part));
            await rename(staged, file);
            await rename(staged + ".sha", file + ".sha");
          }
        },
      };
      if (planned.some((x) => x.kind === "device")) {
        const scene = sceneConfigV2Schema.parse({ ...base, shots: planned });
        const res = await renderSceneVideo({ scene, outputPath: tmp, cacheDir, runtime }, pipeline);
        for (const message of res.warnings) issues.push({ level: "warning", code: "RENDER", message });
      } else {
        for (const i of list.keys())
          for await (const _ of pipeline.stream(i, async function* () {})) throw Error("Unexpected device");
        await mux(tmp);
      }
      throwIfCancelled();
      const audit = await auditRender(s, tmp, options.brief);
      audit.issues.push(...issues);
      if (audit.issues.some((x) => x.level === "error")) throw Error(JSON.stringify(audit.issues));
      for (const [source, original] of hashes)
        if ((await digest(source)) !== original) throw Error("Source changed during render");
      const cacheBytes = budget ? await trimCache(dir, budget) : 0;
      let geometryBytes = 0;
      for (const item of await readdir(cacheDir, { withFileTypes: true })) {
        if (!item.isDirectory() || !/^[a-f0-9]{24}$/.test(item.name)) continue;
        const bucket = path.join(cacheDir, item.name);
        for (const name of await readdir(bucket).catch(() => [])) {
          if (/^f[0-9]+\.vp1c$/.test(name))
            geometryBytes += (await stat(path.join(bucket, name)).catch(() => null))?.size ?? 0;
        }
      }
      throwIfCancelled();
      return {
        geometryBytes,
        receipt: {
          schema: "delivery/v1" as const,
          build,
          ...binding,
          output: await digest(tmp),
          findings: audit.issues,
          ...(parent ? { parent: parent.output } : {}),
        },
        changed,
        outputPath: output,
        workers,
        cacheBytes,
        build,
        audit,
        cuts: list.map(({ c, hit }) => ({ id: c.id, frames: outputFrames(c, fps), hit })),
      };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
}
