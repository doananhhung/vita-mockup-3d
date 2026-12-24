#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import {
  DEFAULT_DEVICE_ID,
  inspectMedia,
  listDevices,
  listEnvPresets,
  preflight,
  renderContactSheet,
  renderPreview,
  renderVideo,
  runBenchmark,
  validateScene,
} from "./index.js";
import { describeUnknownName } from "./suggest.js";

/** Options each command accepts: `values` take an argument, `switches` do not. */
const COMMANDS: Record<string, { values?: string[]; switches?: string[]; positionals?: number }> = {
  preflight: { values: ["--device"] },
  devices: {},
  inspect: { positionals: 1 },
  validate: { positionals: 1 },
  preview: { values: ["--scene", "--out", "--progress", "--frame", "--transparent"], switches: ["--overwrite"] },
  "contact-sheet": { values: ["--scene", "--out", "--cols", "--rows", "--cell-width"], switches: ["--overwrite"] },
  render: { values: ["--scene", "--out"], switches: ["--overwrite"] },
  bench: {
    values: ["--duration", "--fps", "--width", "--height", "--clip-a", "--clip-b", "--out-dir"],
    switches: ["--keep", "--aniso-ab"],
  },
};

/** Rejects unknown, repeated or incomplete options instead of ignoring them. */
function parseArgs(command: string, args: string[]) {
  const spec = COMMANDS[command]!;
  const values = new Map<string, string>();
  const switches = new Set<string>();
  const positionals: string[] = [];
  const known = [...(spec.values ?? []), ...(spec.switches ?? [])];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (values.has(arg) || switches.has(arg)) throw new Error(`Option ${arg} is given twice.`);
    if (spec.switches?.includes(arg)) {
      switches.add(arg);
    } else if (spec.values?.includes(arg)) {
      const value = args[++i];
      if (value === undefined || value.startsWith("--")) throw new Error(`Option ${arg} needs a value.`);
      values.set(arg, value);
    } else if (arg.startsWith("-")) {
      throw new Error(
        known.length ? describeUnknownName("option", arg, known) : `"${command}" takes no options; got ${arg}.`,
      );
    } else {
      if (positionals.length >= (spec.positionals ?? 0)) throw new Error(`Unexpected argument "${arg}".`);
      positionals.push(arg);
    }
  }
  const number = (flag: string): number | undefined => {
    const raw = values.get(flag);
    if (raw === undefined) return undefined;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) throw new Error(`${flag} must be a number, got "${raw}".`);
    return parsed;
  };
  return { values, switches, positionals, number };
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const flags = command !== undefined && Object.hasOwn(COMMANDS, command) ? parseArgs(command, rest) : null;
  switch (command) {
    case "preflight": {
      const report = await preflight(flags!.values.get("--device") ?? DEFAULT_DEVICE_ID);
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exitCode = 1;
      return;
    }
    case "devices": {
      const [devices, envPresets] = await Promise.all([listDevices(), listEnvPresets()]);
      console.log(JSON.stringify({ defaultDeviceId: DEFAULT_DEVICE_ID, devices, envPresets }, null, 2));
      return;
    }
    case "inspect": {
      const target = flags!.positionals[0];
      if (!target) throw new Error("Usage: vita-mockup-3d inspect <media-file>");
      const info = await inspectMedia(target);
      console.log(JSON.stringify(info, null, 2));
      return;
    }
    case "validate": {
      const target = flags!.positionals[0];
      if (!target) throw new Error("Usage: vita-mockup-3d validate <scene.json>");
      const raw = JSON.parse(await readFile(target, "utf8")) as unknown;
      const valid = validateScene(raw);
      console.log(JSON.stringify({ ok: true, scene: valid }, null, 2));
      return;
    }
    case "preview": {
      const sceneFile = flags!.values.get("--scene");
      const outFile = flags!.values.get("--out");
      if (!sceneFile || !outFile) {
        throw new Error(
          "Usage: vita-mockup-3d preview --scene <scene.json> --out <preview.png> [--progress 0.5 | --frame N] [--transparent true|false] [--overwrite]",
        );
      }
      const progress = flags!.number("--progress");
      const frame = flags!.number("--frame");
      const transparentRaw = flags!.values.get("--transparent");
      if (transparentRaw !== undefined && transparentRaw !== "true" && transparentRaw !== "false") {
        throw new Error(`--transparent must be true or false, got "${transparentRaw}".`);
      }
      const raw = JSON.parse(await readFile(sceneFile, "utf8")) as unknown;
      const opts: Parameters<typeof renderPreview>[0] = {
        scene: raw as Parameters<typeof renderPreview>[0]["scene"],
        outputPath: outFile,
        transparent: transparentRaw !== undefined ? transparentRaw !== "false" : true,
        overwrite: flags!.switches.has("--overwrite"),
      };
      if (frame !== undefined) {
        opts.frameIndex = frame;
      } else {
        opts.progress = progress ?? 0.5;
      }
      const res = await renderPreview(opts);
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    case "contact-sheet": {
      const sceneFile = flags!.values.get("--scene");
      const outFile = flags!.values.get("--out");
      if (!sceneFile || !outFile) {
        throw new Error(
          "Usage: vita-mockup-3d contact-sheet --scene <scene.json> --out <sheet.png> [--cols 3] [--rows 3] [--cell-width 360] [--overwrite]",
        );
      }
      const cols = flags!.number("--cols");
      const rows = flags!.number("--rows");
      const cellWidth = flags!.number("--cell-width");
      const raw = JSON.parse(await readFile(sceneFile, "utf8")) as unknown;
      const res = await renderContactSheet({
        scene: raw as Parameters<typeof renderContactSheet>[0]["scene"],
        outputPath: outFile,
        overwrite: flags!.switches.has("--overwrite"),
        ...(cols !== undefined ? { cols } : {}),
        ...(rows !== undefined ? { rows } : {}),
        ...(cellWidth !== undefined ? { cellWidth } : {}),
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    case "render": {
      const sceneFile = flags!.values.get("--scene");
      const outFile = flags!.values.get("--out");
      if (!sceneFile || !outFile) {
        throw new Error("Usage: vita-mockup-3d render --scene <scene.json> --out <output.mp4> [--overwrite]");
      }
      const raw = JSON.parse(await readFile(sceneFile, "utf8")) as unknown;
      const res = await renderVideo({
        scene: raw as Parameters<typeof renderVideo>[0]["scene"],
        outputPath: outFile,
        overwrite: flags!.switches.has("--overwrite"),
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    case "bench": {
      const duration = flags!.number("--duration");
      const fps = flags!.number("--fps");
      const width = flags!.number("--width");
      const height = flags!.number("--height");
      const clipA = flags!.values.get("--clip-a");
      const clipB = flags!.values.get("--clip-b");
      const workDir = flags!.values.get("--out-dir");
      const keepArtifacts = flags!.switches.has("--keep") || workDir !== undefined;
      const anisoAb = flags!.switches.has("--aniso-ab");
      const res = await runBenchmark({
        ...(duration !== undefined ? { durationSec: duration } : {}),
        ...(fps !== undefined ? { fps } : {}),
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        ...(clipA !== undefined ? { clipAPath: clipA } : {}),
        ...(clipB !== undefined ? { clipBPath: clipB } : {}),
        ...(workDir !== undefined ? { workDir } : {}),
        keepArtifacts,
        anisoAb,
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    default:
      console.error(
        "Commands: preflight | devices | inspect <file> | validate <scene.json> | preview --scene <f> --out <png> [--overwrite] | contact-sheet --scene <f> --out <png> [--overwrite] | render --scene <f> --out <mp4> [--overwrite] | bench [--duration 2] [--aniso-ab] [--out-dir <dir>]",
      );
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
