import { mkdir } from "node:fs/promises";
import path from "node:path";
import { screenFilters, type ScreenFit } from "./clip.js";
import { encodeRgbaToPng, openSourceFrameReader, probeClip, resolveMediaSource } from "./ffmpeg.js";
import { publishOutput } from "./publish.js";

export interface CutOutOptions {
  clipPath: string;
  outputPath: string;
  /** [x, y, width, height] in pixels of the recording. */
  rect: readonly [number, number, number, number];
  timeSec?: number | undefined;
  /** Corner radius in pixels of the recording. */
  radiusPx?: number | undefined;
  overwrite?: boolean | undefined;
}

/** Saves one part of a recording as a PNG with round, transparent corners, to float it in front of a phone. */
export async function cutOut(options: CutOutOptions): Promise<{ outputPath: string; width: number; height: number; timeSec: number }> {
  const media = await resolveMediaSource(options.clipPath, "clip");
  const probe = await probeClip(media);
  const source = { width: probe.info.displayWidth, height: probe.info.displayHeight };
  const [x, y, w, h] = options.rect.map(Math.round) as [number, number, number, number];
  if (!(w >= 2 && h >= 2 && x >= 0 && y >= 0 && x + w <= source.width && y + h <= source.height)) {
    throw new Error(`rect ${x},${y},${w},${h} must be x,y,width,height inside the ${source.width}x${source.height} recording.`);
  }
  const { frameTimesSec, endSec } = probe.timeline;
  const wanted = options.timeSec ?? 0;
  if (!(wanted >= 0 && (probe.timeline.still || wanted <= endSec))) {
    throw new Error(`time ${wanted} s is not in the recording, which is ${endSec.toFixed(2)} s long.`);
  }
  const later = frameTimesSec.findIndex((time) => time > wanted + 1e-3);
  const index = Math.max(0, (later < 0 ? frameTimesSec.length : later) - 1);
  const whole: ScreenFit = {
    fit: "cover", source, texture: source,
    visibleSource: { x: 0, y: 0, ...source }, screenRect: { x: 0, y: 0, ...source },
  };
  const filters = [...screenFilters(whole, [0, 0, 0], probe.assumeBt709 ? "bt709" : undefined), `crop=${w}:${h}:${x}:${y}:exact=1`];
  const reader = openSourceFrameReader(media.input, [index], filters, w, h, probe.framePts);
  let rgb: Buffer;
  try {
    rgb = Buffer.from(await reader.frame(index));
  } finally {
    await reader.close();
  }
  const rgba = new Uint8Array(w * h * 4);
  const radius = Math.min(Math.max(0.5, options.radiusPx ?? 0), w / 2, h / 2);
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      const i = row * w + col;
      rgba.set(rgb.subarray(i * 3, i * 3 + 3), i * 4);
      // Distance past the centre of the nearest corner's circle.
      const dx = Math.max(radius - col - 0.5, col + 0.5 - (w - radius), 0);
      const dy = Math.max(radius - row - 0.5, row + 0.5 - (h - radius), 0);
      rgba[i * 4 + 3] = Math.round(255 * Math.min(1, Math.max(0, radius - Math.hypot(dx, dy) + 0.5)));
    }
  }
  await mkdir(path.dirname(path.resolve(options.outputPath)), { recursive: true });
  await publishOutput(options.outputPath, options.overwrite, [options.clipPath], (tempPath) => encodeRgbaToPng(rgba, w, h, tempPath));
  return { outputPath: options.outputPath, width: w, height: h, timeSec: frameTimesSec[index] ?? 0 };
}
