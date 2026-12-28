import { createCanvas } from "@napi-rs/canvas";
import { spawn } from "node:child_process";
import { once } from "node:events";
import "./font.mjs";
const clamp = (x) => Math.min(1, Math.max(0, x)),
  ease = (x) => 1 - (1 - clamp(x)) ** 4;
export async function compose(n, { width: w, height: h, fps, source, shots }) {
  const c = createCanvas(w, h),
    g = c.getContext("2d");
  function rect(x, y, w, h, r, fill) {
    g.fillStyle = fill;
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.fill();
  }
  function dot(x, y, r, color) {
    g.fillStyle = color;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  function paint(l, t) {
    const [kind, ...a] = l;
    if (kind === "swatches") {
      const [selected, y, colors] = a;
      for (let i = 0; i < colors.length; i++) {
        const x =
          selected < 0
            ? w / 2 + (i - (colors.length - 1) / 2) * 40
            : Math.min(w * 0.13, w - 34 - (colors.length - 1) * 38) + i * 38;
        if (i === selected) dot(x, y, 15, "#ffffff");
        dot(x, y, 11, colors[i]);
      }
    } else if (kind === "star") {
      const [x, y, r, color, delay] = a;
      g.translate(x, y + 7 * Math.sin(t * 4));
      g.rotate(t * 0.5);
      g.fillStyle = "#" + color;
      g.beginPath();
      for (let i = 0; i < 16; i++) {
        let p = (i * Math.PI) / 8,
          R = r * (i % 2 ? 0.36 : 1) * ease((t - delay) / 0.4);
        g.lineTo(R * Math.cos(p), R * Math.sin(p));
      }
      g.fill();
    } else if (kind === "line") {
      const [x, y, width, color, delay] = a;
      if (t <= delay) return;
      g.strokeStyle = "#" + color;
      g.lineCap = "round";
      g.lineWidth = 7;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + width * ease((t - delay) / 0.58), y - 5);
      g.stroke();
    } else {
      const [s, x, y, size, color] = a,
        pill = kind === "pill",
        left = kind === "label",
        z = t - a[pill ? 6 : 5];
      if (z < 0) return;
      g.font = "800 " + size + "px Be";
      g.textBaseline = "middle";
      g.textAlign = left ? "left" : "center";
      const len = g.measureText(s).width;
      if (len > (left ? w - x - 14 : w - 24))
        throw Error("overflow " + s + " " + len);
      g.globalAlpha = clamp(z * 9);
      g.translate(x, y + (1 - ease(z / 0.38)) * 39);
      if (pill)
        rect(
          -len / 2 - 32,
          -size * 0.5 - 22,
          len + 64,
          size + 44,
          46,
          "#" + color,
        );
      g.fillStyle = "#" + (pill ? a[5] : color);
      g.fillText(s, 0, 0);
    }
  }
  const p = spawn(
    "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-i",
      n + ".base.mp4",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "-s",
      w + "x" + h,
      "-r",
      String(fps),
      "-i",
      "pipe:0",
      "-filter_complex",
      "[0:v][1:v]overlay=shortest=1:format=auto,format=yuv420p",
      "-an",
      "-r",
      String(fps),
      "-c:v",
      "libx264",
      "-crf",
      "16",
      "-preset",
      "veryfast",
      "-threads",
      "2",
      "-movflags",
      "+faststart",
      n + ".mp4",
    ],
    { stdio: ["pipe", "ignore", "inherit"] },
  );
  let failure;
  p.stdin.on("error", (err) => {
    failure = err;
  });
  const done = once(p, "close").catch((err) => {
    failure = err;
    return [-1];
  });
  try {
    for (const s of shots)
      for (let i = 0; i < s.frames; i++) {
        g.clearRect(0, 0, w, h);
        for (const l of s.layers) {
          g.save();
          paint(l, i / fps);
          g.restore();
        }
        if (failure || p.stdin.destroyed)
          throw failure ?? Error("ffmpeg pipe closed");
        if (!p.stdin.write(Buffer.from(c.data())))
          await new Promise((resolve, reject) => {
            p.stdin.write("", (err) => (err ? reject(err) : resolve()));
          });
      }
  } finally {
    p.stdin.end();
    await done;
  }
  if (failure) throw failure;
  if ((await done)[0]) throw Error("ffmpeg failed");
}
