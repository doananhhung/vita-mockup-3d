import assert from "node:assert/strict";
import { test } from "node:test";
import { splitBodyCache } from "../dist/render/cache.js";
import { createShotFrameComposer } from "../dist/render/compose-frame.js";

test("held poses share the cache budget with compressed frames", () => {
  const mib = 1024 * 1024;
  for (const workers of [1, 2, 3, 8]) {
    for (const bytes of [0, 1, 8193, 64 * mib, 512 * mib]) {
      const { compressed, perWorker } = splitBodyCache(bytes, workers, true);
      assert.equal(compressed + workers * perWorker, bytes);
      assert.ok(perWorker >= 0 && perWorker <= 16 * mib);
      assert.ok(compressed >= bytes / 2);
      assert.deepEqual(splitBodyCache(bytes, workers, false), { compressed: bytes, perWorker: 0 });
    }
  }
});

test("a held phone reuses its body but follows the current UI and releases the previous pose", async () => {
  for (const heldLimit of [0, 19, 20]) {
    const reads = [];
    const cache = {
      async get(key, index) {
        reads.push(index);
        const bytes = new Uint8Array(16);
        bytes[0] = index;
        return { frame: { metaJson: "{}", bodyRgba: bytes.subarray(0, 4) } };
      },
    };
    const wasm = {
      composite_pass2_frame_v2(meta, body, alpha, spec, screen) {
        return Uint8Array.of(body[0], screen[0], 0);
      },
    };
    const bodyFrames = [0, 0, 2, 2, 0];
    const compose = createShotFrameComposer(wasm, cache, {
      heldLimit, width: 1, height: 1, fps: 30, layered: false,
      shot: { backgroundOrbs: [], devices: [{ blurKeyframes: [], opacityKeyframes: [] }] },
      devices: [{ bodyFrames, step1Key: "phone", pass2ParamsJson: "{}" }],
    });
    for (const [i, pose] of bodyFrames.entries()) {
      const main = { buffer: Uint8Array.of(i, 0, 0), width: 1, height: 1 };
      const { frameRgb } = await compose(i, [{ main }]);
      assert.deepEqual([...frameRgb], [pose, i, 0]);
    }
    assert.deepEqual(reads, heldLimit === 20 ? [0, 2, 0] : bodyFrames);
  }
});
