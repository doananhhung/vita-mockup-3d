import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Pass1Cache, renderVideo } from "../dist/index.js";
import { Pass2Pool } from "../dist/render/pass2-pool.js";
import { freshDir, makeClip } from "./helpers.mjs";

const dir = freshDir("parallel-frames");
const file = (name) => path.join(dir, name);
const clip = makeClip(file("clip.mp4"), { width: 120, height: 260, frames: 20, paint: (k, x, y) => [k * 12, x * 2, y % 256] });

const phone = (id, deviceId, extra = {}) => ({
  id, deviceId,
  motion: { preset: "gentle_float" },
  screenSegment: { path: clip, fit: "cover" },
  ...extra,
});
/** Two phones that fade and blur over a moving background, a lone phone, and a shot without a phone. */
const scene = {
  schemaVersion: "2.0",
  resolution: { width: 180, height: 320 },
  fps: 15,
  background: { type: "linear_gradient", topRgb: [20, 30, 60], bottomRgb: [90, 40, 120] },
  shots: [
    {
      id: "pair", durationSec: 1.2,
      backgroundOrbs: [{ centerX: 0.3, centerY: 0.4, radius: 0.4, colorRgb: [255, 120, 60], driftX: 0.2, driftY: 0.1 }],
      devices: [
        phone("a", "iphone-18-pro-max", { opacityKeyframes: [{ timeSec: 0, value: 0 }, { timeSec: 0.4, value: 1 }] }),
        phone("b", "iphone-duo", { blurKeyframes: [{ timeSec: 0, value: 12 }, { timeSec: 0.6, value: 0 }], foldKeyframes: [{ timeSec: 0, value: 1 }, { timeSec: 1, value: 0 }] }),
      ],
    },
    { id: "alone", durationSec: 1, devices: [phone("c", "galaxy-s26-ultra")] },
    { id: "text", kind: "graphic", durationSec: 0.6 },
  ],
};
const render = (name, workerCount, extra = {}) =>
  renderVideo({ scene, outputPath: file(name), cacheDir: file("cache"), runtime: { workerCount, enableStep2Cache: false }, ...extra });

test("frames drawn on several cores make the same video as one core", async () => {
  await render("several.mp4", 3);
  await render("one.mp4", 1);
  assert.deepEqual(readFileSync(file("several.mp4")), readFileSync(file("one.mp4")));
});

test("3D frames that are only left in memory still reach the workers", async () => {
  const cacheDir = file("cache-memory");
  const cache = new Pass1Cache(cacheDir, 1 << 28, 1 << 28);
  await render("filled.mp4", 1, { cache });
  rmSync(cacheDir, { recursive: true });
  await render("restored.mp4", 3, { cache });
  assert.deepEqual(readFileSync(file("restored.mp4")), readFileSync(file("filled.mp4")));
});

test("a frame that a worker cannot read stops the render and leaves no video", async () => {
  class Unwritten extends Pass1Cache {
    async restoreToDisk(key) {
      // As if another process had removed a frame in between.
      const folder = path.join(this.directory, key);
      rmSync(path.join(folder, readdirSync(folder).sort()[9]), { force: true });
    }
  }
  const cache = new Unwritten(file("cache"), 0, 1 << 28);
  await assert.rejects(render("broken.mp4", 3, { cache }), /Missing Step 1 cache entry/);
  assert.ok(!existsSync(file("broken.mp4")));
});

test("a worker that is gone refuses frames instead of never answering", { timeout: 20000 }, async () => {
  const pool = new Pass2Pool(file("cache"), 2);
  await pool.close();
  await assert.rejects(pool.draw(0, []), /exited unexpectedly/);
  await assert.rejects(pool.draw(1, []), /exited unexpectedly/);
});
