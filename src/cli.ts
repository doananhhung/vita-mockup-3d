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

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "preflight": {
      const report = await preflight(parseFlag(rest, "--device") ?? DEFAULT_DEVICE_ID);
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
      const target = rest[0];
      if (!target) throw new Error("Usage: vita-mockup-3d inspect <media-file>");
      const info = await inspectMedia(target);
      console.log(JSON.stringify(info, null, 2));
      return;
    }
    case "validate": {
      const target = rest[0];
      if (!target) throw new Error("Usage: vita-mockup-3d validate <scene.json>");
      const raw = JSON.parse(await readFile(target, "utf8")) as unknown;
      const valid = validateScene(raw);
      console.log(JSON.stringify({ ok: true, scene: valid }, null, 2));
      return;
    }
    case "preview": {
      const sceneFile = parseFlag(rest, "--scene");
      const outFile = parseFlag(rest, "--out");
      if (!sceneFile || !outFile) {
        throw new Error(
          "Usage: vita-mockup-3d preview --scene <scene.json> --out <preview.png> [--progress 0.5 | --frame N] [--transparent true|false]",
        );
      }
      const raw = JSON.parse(await readFile(sceneFile, "utf8")) as unknown;
      const progressRaw = parseFlag(rest, "--progress");
      const frameRaw = parseFlag(rest, "--frame");
      const transparentRaw = parseFlag(rest, "--transparent");
      const opts: Parameters<typeof renderPreview>[0] = {
        scene: raw as Parameters<typeof renderPreview>[0]["scene"],
        outputPath: outFile,
        transparent: transparentRaw !== undefined ? transparentRaw !== "false" : true,
      };
      if (frameRaw !== undefined) {
        opts.frameIndex = Number(frameRaw);
      } else {
        opts.progress = progressRaw !== undefined ? Number(progressRaw) : 0.5;
      }
      const res = await renderPreview(opts);
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    case "contact-sheet": {
      const sceneFile = parseFlag(rest, "--scene");
      const outFile = parseFlag(rest, "--out");
      if (!sceneFile || !outFile) {
        throw new Error(
          "Usage: vita-mockup-3d contact-sheet --scene <scene.json> --out <sheet.png> [--cols 3] [--rows 3] [--cell-width 360]",
        );
      }
      const raw = JSON.parse(await readFile(sceneFile, "utf8")) as unknown;
      const colsRaw = parseFlag(rest, "--cols");
      const rowsRaw = parseFlag(rest, "--rows");
      const cellW = parseFlag(rest, "--cell-width");
      const res = await renderContactSheet({
        scene: raw as Parameters<typeof renderContactSheet>[0]["scene"],
        outputPath: outFile,
        ...(colsRaw !== undefined ? { cols: Number(colsRaw) } : {}),
        ...(rowsRaw !== undefined ? { rows: Number(rowsRaw) } : {}),
        ...(cellW !== undefined ? { cellWidth: Number(cellW) } : {}),
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    case "render": {
      const sceneFile = parseFlag(rest, "--scene");
      const outFile = parseFlag(rest, "--out");
      if (!sceneFile || !outFile) {
        throw new Error("Usage: vita-mockup-3d render --scene <scene.json> --out <output.mp4>");
      }
      const raw = JSON.parse(await readFile(sceneFile, "utf8")) as unknown;
      const res = await renderVideo({
        scene: raw as Parameters<typeof renderVideo>[0]["scene"],
        outputPath: outFile,
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    case "bench": {
      const durationRaw = parseFlag(rest, "--duration");
      const fpsRaw = parseFlag(rest, "--fps");
      const widthRaw = parseFlag(rest, "--width");
      const heightRaw = parseFlag(rest, "--height");
      const clipA = parseFlag(rest, "--clip-a");
      const clipB = parseFlag(rest, "--clip-b");
      const workDir = parseFlag(rest, "--out-dir");
      const keepArtifacts = rest.includes("--keep") || workDir !== undefined;
      const anisoAb = rest.includes("--aniso-ab");
      const res = await runBenchmark({
        ...(durationRaw !== undefined ? { durationSec: Number(durationRaw) } : {}),
        ...(fpsRaw !== undefined ? { fps: Number(fpsRaw) } : {}),
        ...(widthRaw !== undefined ? { width: Number(widthRaw) } : {}),
        ...(heightRaw !== undefined ? { height: Number(heightRaw) } : {}),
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
        "Commands: preflight | devices | inspect <file> | validate <scene.json> | preview --scene <f> --out <png> | contact-sheet --scene <f> --out <png> | render --scene <f> --out <mp4> | bench [--duration 2] [--aniso-ab] [--out-dir <dir>]",
      );
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
