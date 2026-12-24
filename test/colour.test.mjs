// Video output must be tagged limited-range BT.709 and keep brand colours when decoded as such.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { renderVideo } from "../dist/index.js";
import { ffmpeg, ffprobeJson, freshDir, frontalScene, makeClip, pixel } from "./helpers.mjs";

const BRAND = [24, 200, 110];
const AS_BT709 = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p," +
  "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv";

const dir = freshDir("colour");
const size = { width: 120, height: 260, frames: 3, paint: () => BRAND };
const clips = {
  "untagged BT.601": makeClip(path.join(dir, "untagged.mp4"), size),
  "tagged BT.709": makeClip(path.join(dir, "bt709.mp4"), { ...size, args: ["-vf", AS_BT709, "-pix_fmt", "yuv420p"] }),
};

for (const [name, clip] of Object.entries(clips)) {
  test(`a flat brand colour survives render and BT.709 decode (${name} clip)`, async () => {
    const output = path.join(dir, `${path.basename(clip, ".mp4")}-out.mp4`);
    await renderVideo({
      scene: frontalScene({
        durationSec: 0.3,
        background: { type: "solid", rgb: BRAND },
        screenClip: { path: clip, keepAudio: false },
      }),
      outputPath: output,
      cacheDir: path.join(dir, "cache"),
    });

    const [stream] = ffprobeJson(output).streams;
    assert.equal(stream.color_space, "bt709");
    assert.equal(stream.color_primaries, "bt709");
    assert.equal(stream.color_transfer, "bt709");
    assert.equal(stream.color_range, "tv");
    assert.equal(stream.pix_fmt, "yuv420p");

    const frame = ffmpeg(["-i", output, "-frames:v", "1", "-vf", "scale=in_color_matrix=bt709:in_range=tv,format=rgb24",
      "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
    for (const [where, x, y] of [["background", 8, 8], ["screen", 180, 320]]) {
      const got = pixel(frame, 360, x, y);
      got.forEach((value, i) => assert.ok(Math.abs(value - BRAND[i]) <= 3, `${where} ${got} vs ${BRAND}`));
    }
  });
}

// The same BT.709 pixels, with and without the tag. Only HD video is assumed to be BT.709.
const encoded = (name, width, height, matrix, tag) =>
  makeClip(path.join(dir, name), {
    width, height, frames: 3, paint: () => BRAND,
    args: ["-vf", `scale=out_color_matrix=${matrix}:out_range=tv,format=yuv420p,setparams=colorspace=${tag}`, "-pix_fmt", "yuv420p"],
  });

for (const [name, clip, assumed] of [
  ["untagged HD BT.709", encoded("hd-untagged.mp4", 720, 1280, "bt709", "unknown"), true],
  ["tagged HD BT.601", encoded("hd-601.mp4", 720, 1280, "bt601", "smpte170m"), false],
  ["untagged small BT.601", encoded("small-untagged.mp4", 360, 640, "bt601", "unknown"), false],
  // Browser recorders write VP8, whose colours are BT.601 whatever the size.
  ["HD VP8", makeClip(path.join(dir, "hd.webm"), {
    width: 720, height: 1280, frames: 3, paint: () => BRAND, args: ["-c:v", "libvpx", "-b:v", "2M", "-pix_fmt", "yuv420p"],
  }), false],
]) {
  test(`screen colours: ${name}`, async () => {
    const output = path.join(dir, `${path.basename(clip)}-out.mp4`);
    const { warningDetails } = await renderVideo({
      scene: frontalScene({ durationSec: 0.3, screenClip: { path: clip, keepAudio: false, fit: "cover" } }),
      outputPath: output,
      cacheDir: path.join(dir, "cache"),
    });
    assert.equal(warningDetails.some((w) => w.code === "CLIP_COLOR_ASSUMED_BT709"), assumed);
    const frame = ffmpeg(["-i", output, "-frames:v", "1", "-vf", "scale=in_color_matrix=bt709:in_range=tv,format=rgb24",
      "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
    const got = pixel(frame, 360, 180, 320);
    got.forEach((value, i) => assert.ok(Math.abs(value - BRAND[i]) <= 3, `${got} vs ${BRAND}`));
  });
}
