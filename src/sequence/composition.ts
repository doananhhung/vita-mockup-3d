import { writeFile } from "node:fs/promises";
import { loadCanvasModule } from "../render/overlay.js";
import { BUNDLED_FONT_FAMILY } from "../render/fonts.js";
import { moveShot } from "../director/move-phone.js";
import { runFfmpeg } from "../media/ffmpeg.js";
import { heldFrames, outputFrames, type Sequence, type Cut } from "./schema.js";
import type { Finding } from "./project.js";

export function bandOf(c: Cut) {
  return c.kind === "graphic" ? undefined : c.band;
}
function even(n: number) {
  return Math.floor(n / 2) * 2;
}
export function placement(s: Sequence, c: Cut) {
  const { width: w, height: h } = s.resolution,
    b = bandOf(c);
  const strip = b ? even(h * b.size) : 0;
  if (b?.layout === "full") return { strip, scale: 1, width: w, x: 0, y: 0 };
  const scale = (h - strip) / h,
    width = even(w * scale);
  return { strip, scale, width, x: even((w - width) / 2), y: b?.edge === "top" ? strip : 0 };
}

/** The cut with its phone in the room that the text leaves. The background stays as large as the frame. */
export function laidOut<T extends Cut>(s: Sequence, c: T): T {
  const b = bandOf(c);
  if (c.kind !== "device" || b?.layout !== "full") return c;
  const { height } = s.resolution,
    { strip } = placement(s, c);
  return moveShot(c as Parameters<typeof moveShot>[0], (height - strip) / height, [0, ((b.edge === "top" ? 1 : -1) * strip) / (2 * height)], s.resolution, s.resolution) as T;
}

// A fixed type size keeps copy-only edits from moving neighbouring content.
async function artwork(s: Sequence, c: Cut) {
  const b = bandOf(c);
  if (!b) return;
  const mod = await loadCanvasModule();
  if (!mod) throw Error("Install @napi-rs/canvas for bands");
  const w = s.resolution.width,
    { strip } = placement(s, c);
  const canvas = mod.createCanvas(w, strip),
    ctx = canvas.getContext("2d");
  if (b.bg && b.layout === "full") {
    // Fades out towards the phone, so there is no line across the background.
    const shade = b.edge === "top" ? ctx.createLinearGradient(0, 0, 0, strip) : ctx.createLinearGradient(0, strip, 0, 0);
    shade.addColorStop(0, b.bg);
    shade.addColorStop(0.55, b.bg + "cc");
    shade.addColorStop(1, b.bg + "00");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, w, strip);
  } else if (b.bg) {
    ctx.fillStyle = b.bg;
    ctx.fillRect(0, 0, w, strip);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = b.fg;
  const small = Math.round(0.62 * b.font);
  function line(text: string, size: number, y: number, bold: boolean) {
    ctx.font = (bold ? "bold " : "") + size + 'px "' + BUNDLED_FONT_FAMILY + '"';
    if (ctx.measureText(text).width > w * 0.92 || size < 1 || y - size * 0.65 < 0 || y + size * 0.65 > strip)
      throw Error(c.id + ": shorten band copy or explicitly adjust font/size");
    ctx.fillText(text, w / 2, y);
  }
  line(b.text, b.font, strip / 2 - (b.detail ? small * 0.72 : 0), true);
  if (b.detail) line(b.detail, small, strip / 2 + b.font * 0.68, false);
  return canvas;
}
export async function checkBands(s: Sequence, issues: Finding[]) {
  let last = "",
    words = 0,
    frames = 0,
    id = "";
  const flush = () => {
    if (words * s.fps > frames * 4)
      issues.push({
        level: "warning",
        shot: id,
        code: "READING_TIME",
        message: "Check continuous reading time: " + (frames / s.fps).toFixed(2) + "s",
      });
  };
  for (const c of s.shots) {
    const b = bandOf(c);
    if (!b) {
      flush();
      last = "";
      words = frames = 0;
      continue;
    }
    await artwork(s, c);
    const key = JSON.stringify({ ...b, evidence: undefined });
    if (last !== key) {
      flush();
      last = key;
      frames = 0;
      words = (b.text + " " + (b.detail ?? "")).trim().split(/\s+/).length;
      id = c.id;
    }
    frames += outputFrames(c, s.fps);
    const lum = (hex: string) =>
      [0.2126, 0.7152, 0.0722].reduce((sum, k, i) => {
        const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
        return sum + k * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      }, 0.05);
    const plain = c.kind === "device" ? (c.background ?? s.background) : undefined;
    if (b.layout !== "full" && plain && !(plain.type === "solid" && b.bg?.toLowerCase() === "#" + plain.rgb.map((v) => v.toString(16).padStart(2, "0")).join("")))
      issues.push({ level: "warning", shot: c.id, code: "BAND_EDGE", message: "The band ends in a visible edge, because the cut is made smaller beside it. For a new video set band.layout to \"full\"; this changes the picture of an approved one" });
    const a = lum(b.bg ?? b.fg),
      d = lum(b.fg);
    if (b.bg && Math.max(a, d) / Math.min(a, d) < 4.5)
      issues.push({ level: "warning", shot: c.id, code: "LOW_CONTRAST", message: "Check text contrast" });
    if ((b.font * 360) / s.resolution.width < (b.detail ? 22 : 17))
      issues.push({ level: "warning", shot: c.id, code: "SMALL_COPY", message: "Check band at phone size" });
  }
  flush();
}

// Work on a new file, never overwrite a hard-linked cache entry.
export async function composeCut(s: Sequence, c: Cut, source: string, target: string, still = false) {
  const { width: w, height: h } = s.resolution,
    { strip, width, x, y } = placement(s, c);
  const args = ["-v", "error", "-n", "-i", source];
  const canvas = await artwork(s, c),
    b = bandOf(c);
  let graph = "[0:v]setsar=1";
  if (canvas && b) {
    const image = target + ".band.png";
    await writeFile(image, (canvas as typeof canvas & { toBuffer(format: "image/png"): Buffer }).toBuffer("image/png"));
    args.push("-i", image);
    graph += b.layout === "full" ? "[plate];[plate][1:v]overlay=0:" + (b.edge === "top" ? 0 : h - strip) + ":repeatlast=1" :
      ",scale=" +
      width +
      ":" +
      (h - strip) +
      ":flags=lanczos,pad=" +
      w +
      ":" +
      h +
      ":" +
      x +
      ":" +
      y +
      ":0x" +
      b.bg!.slice(1) +
      ",setsar=1[plate];[plate][1:v]overlay=0:" +
      (y ? 0 : h - strip) +
      ":repeatlast=1";
  }
  if (!still) {
    const n = heldFrames(c, s.fps);
    if (n) graph += ",tpad=stop_mode=clone:stop=" + n;
    graph +=
      ",settb=AVTB,setpts=N/(" +
      s.fps +
      "*TB),format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv";
  }
  args.push("-filter_complex_threads", "1", "-filter_complex", graph + "[out]", "-map", "[out]", "-an");
  if (still) args.push("-frames:v", "1");
  else args.push("-r", String(s.fps), "-c:v", "libx264", "-preset", "veryfast", "-crf", "16");
  await runFfmpeg([...args, target], "compose " + c.id);
}
