import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, stat } from "node:fs/promises";
import { listDevices, Pass1Cache, renderVideo, resolveRuntimeConfig } from "../dist/index.js";

await mkdir(".cache", { recursive: true });
const dir = await mkdtemp(".cache/android-test-");
const cache = new Pass1Cache(dir, 32 * 1024 ** 2, 32 * 1024 ** 2);
assert.equal(resolveRuntimeConfig({ maxScreenWidth: 1441 }).maxScreenWidth, 1440);
assert.throws(() => resolveRuntimeConfig({ maxScreenWidth: 0 }), RangeError);

const samsung = (await listDevices()).find(d => d.deviceId === "galaxy-s26-ultra");
assert.ok(samsung);
{
  const { deviceId } = samsung;
  assert.equal((await stat('assets/models/' + deviceId + '.glb')).size, samsung.glbSizeBytes);
  // Adjacent and non-adjacent duplicates, including a return to frame zero.
  const keyframes = [0, 0, 40, 0].map((yaw, i) => ({
    timeSec: i / 4, deviceRotationDeg: [0, yaw, 0],
  }));
  const scene = {
    deviceId, resolution: { width: 180, height: 320 }, durationSec: 1, fps: 4,
    motion: { archetype: "keyframes", floatAmplitude: 0, keyframes },
  };
  const render = (name, workerCount) => renderVideo({
    scene, cache, cacheDir: dir, outputPath: dir + '/' + deviceId + name + '.mp4',
    runtime: { workerCount },
  });
  const cold = await render("cold", 2);
  assert.equal(cold.pass1RenderedFrames, 2);
  assert.equal(cold.pass1ReusedFrames, 2);
  const warm = await render("warm", 1);
  assert.equal(warm.pass1CacheHitsRam, 2);
  assert.equal(warm.pass1RenderedFrames, 0);
  assert.deepEqual(await readFile(cold.outputPath), await readFile(warm.outputPath));
  console.log(deviceId, "OK");
}
