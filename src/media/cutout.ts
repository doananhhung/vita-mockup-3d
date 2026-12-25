import { mkdir, readFile, writeFile } from "node:fs/promises";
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

const CUT_KEY = "vita-mockup-3d cutout";

/** Where a card was cut: written into the picture, so another recording can be told from the one it shows. */
export interface CutOrigin {
  clipPath: string;
  rect: [number, number, number, number];
  timeSec: number;
  radiusPx?: number;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Adds a tEXt chunk before the end of a PNG. JSON escapes keep it in the Latin-1 that such a chunk may hold. */
function withOrigin(png: Buffer, origin: CutOrigin): Buffer {
  const json = JSON.stringify(origin).replace(/[^\x20-\x7e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const body = Buffer.from(`tEXt${CUT_KEY}\0${json}`, "latin1");
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(body.length - 4, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  const end = png.length - 12;
  return Buffer.concat([png.subarray(0, end), chunk, png.subarray(end)]);
}

/** Reads where a picture was cut from a recording, or `null` when `cutOut` did not make it. */
export async function readCutOrigin(file: string): Promise<CutOrigin | null> {
  const png = await readFile(file).catch(() => null);
  if (!png || png.subarray(1, 4).toString("latin1") !== "PNG") return null;
  for (let at = 8; at + 12 <= png.length; at += png.readUInt32BE(at) + 12) {
    if (png.subarray(at + 4, at + 8).toString("latin1") !== "tEXt") continue;
    const [key, json] = png.subarray(at + 8, at + 8 + png.readUInt32BE(at)).toString("latin1").split("\0");
    if (key === CUT_KEY && json) return JSON.parse(json) as CutOrigin;
  }
  return null;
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
  await publishOutput(options.outputPath, options.overwrite, [options.clipPath], async (tempPath) => {
    await encodeRgbaToPng(rgba, w, h, tempPath);
    const origin: CutOrigin = { clipPath: options.clipPath, rect: [x, y, w, h], timeSec: frameTimesSec[index] ?? 0, ...(options.radiusPx ? { radiusPx: options.radiusPx } : {}) };
    await writeFile(tempPath, withOrigin(await readFile(tempPath), origin));
  });
  return { outputPath: options.outputPath, width: w, height: h, timeSec: frameTimesSec[index] ?? 0 };
}
