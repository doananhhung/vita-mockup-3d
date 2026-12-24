import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { renderVideo } from "../dist/index.js";

await mkdir(".cache", {recursive: true});
const dir = await mkdtemp(".cache/temporal-");
const width = 360, height = 782;
const frame = Buffer.alloc(width * height * 3, 32);
const frames = [];
// Distinct narrow bands, the final row, a hold and updates behind the device.
for (const y of [0, 311, 311, 781, 0, 333, 758, 758]) {
  frame.fill(210, y * width * 3, (y + 1) * width * 3);
  frames.push(Buffer.from(frame));
}
const path = dir + "/rows.mkv";
execFileSync("ffmpeg", ["-v","error","-f","rawvideo","-pixel_format","rgb24",
  "-video_size",width+"x"+height,"-framerate","8","-i","pipe:0","-c:v","ffv1",path],
  { input: Buffer.concat(frames) });
const scene = {
  deviceId: "galaxy-s26-ultra", durationSec: 1, fps: 8,
  resolution: {width: 288, height: 512}, screenClip: {path, keepAudio:false},
  motion: {archetype:"keyframes", floatAmplitude:0,
    keyframes:[0,0,0,0,180,180,0,0].map((yaw,i)=>({timeSec:i/8,deviceRotationDeg:[0,yaw,0]}))},
};
const run = name => renderVideo({scene, cacheDir:dir, outputPath:dir+"/"+name+".mp4",runtime:{workerCount:1}});
const cold = await run("cold");
assert.equal(cold.pass1RenderedFrames,2);
assert.ok(cold.pass2ReusedFrames >= 2);
assert.ok(cold.screenRowsUploaded > 0 && cold.screenRowsUploaded < 4 * height);
await writeFile(dir+"/"+cold.cacheKey+"/f00000.vp1c","bad cache");
const repaired = await run("repair");
assert.equal(repaired.pass1RenderedFrames,1);
assert.equal(repaired.pass1CacheHitsDisk,1);
assert.deepEqual(await readFile(cold.outputPath),await readFile(repaired.outputPath));
console.log("Temporal reuse and cache repair OK",cold.pass2ReusedFrames,cold.screenRowsUploaded);
