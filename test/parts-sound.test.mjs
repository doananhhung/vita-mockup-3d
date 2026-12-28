// Sound over pictures that are finished and cached stretch by stretch between hard cuts.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { renderVideo } from "../dist/index.js";
import { ffmpeg, freshDir } from "./helpers.mjs";

const dir = freshDir("parts-sound");
const file = (name) => path.join(dir, name);
const clip = file("clip.mp4"), knock = file("knock.wav"), hum = file("hum.wav");
ffmpeg(["-f", "lavfi", "-i", "color=c=gray:s=180x390:r=10:d=4", "-f", "lavfi", "-i", "sine=f=1000:r=48000:d=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", clip]);
ffmpeg(["-f", "lavfi", "-i", "sine=f=3000:r=48000:d=0.2", knock]);
ffmpeg(["-f", "lavfi", "-i", "sine=f=200:r=48000:d=4", hum]);

const scene = (text = "One", sfxVolume = 0) => ({
  schemaVersion: "2.0", purpose: "device", resolution: { width: 360, height: 640 }, fps: 30,
  shots: ["a", "b", "c"].map((id, i) => ({ id, durationSec: 1.1, motion: { preset: "gentle_float" }, screenSegment: { path: clip, startSec: i, endSec: i + 1.1 } })),
  overlays: [{ id: "t", kind: "headline", slot: "top_safe", shotId: "a", text }],
  audio: { clipAudio: { enabled: true, volumeDb: -20 }, bgm: { path: hum, volumeDb: -20, fadeOutSec: 0 }, sfx: [{ path: knock, startSec: 2.2, volumeDb: sfxVolume }], normalizeLoudness: false },
});
const render = async (input, name) => {
  const result = await renderVideo({ scene: input, outputPath: file(name), cacheDir: file("cache"), overwrite: true });
  const sound = ffmpeg(["-i", file(name), "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1"]);
  const packets = ffmpeg(["-i", file(name), "-map", "0:v", "-c", "copy", "-f", "framemd5", "pipe:1"]).toString().split("\n").filter((line) => line && !line.startsWith("#"));
  return { result, packets, sound: new Int16Array(sound.buffer.slice(sound.byteOffset, sound.byteOffset + sound.length)) };
};
/** Strength of one tone in 10 ms from `sec` on. */
const tone = (sound, hz, sec) => {
  let [re, im] = [0, 0];
  for (let i = 0, at = Math.round(sec * 48000); i < 480; i++) {
    const v = sound[at + i] ?? 0;
    re += v * Math.cos((2 * Math.PI * hz * i) / 48000);
    im += v * Math.sin((2 * Math.PI * hz * i) / 48000);
  }
  return Math.hypot(re, im) / 480;
};

test("sound keeps its time over hard cuts, and edits of text and sound do not touch each other", async () => {
  const first = await render(scene(), "1.mp4");
  assert.deepEqual(first.result.partsReused, { reused: 0, total: 3 });
  assert.equal(first.packets.length, 99);
  assert.ok(Math.abs(first.sound.length / 48000 - 3.3) < 0.05, `sound lasts ${first.sound.length / 48000} s`);
  const loud = tone(first.sound, 3000, 2.3);
  let onset = 0;
  while (tone(first.sound, 3000, onset) < loud / 2) onset += 0.005;
  assert.ok(Math.abs(onset - 2.2) <= 0.02, `the sound on the second cut starts at ${onset}`);
  for (const sec of [0.5, 1.6, 2.7]) {
    assert.ok(tone(first.sound, 1000, sec) > 100, `no clip sound at ${sec}`);
    assert.ok(tone(first.sound, 200, sec) > 100, `no music at ${sec}`);
  }

  const text = await render(scene("Two"), "2.mp4");
  assert.deepEqual(text.result.partsReused, { reused: 2, total: 3 });
  assert.deepEqual(text.sound, first.sound);
  assert.deepEqual(text.packets.slice(33), first.packets.slice(33));
  assert.notDeepEqual(text.packets.slice(0, 33), first.packets.slice(0, 33));

  const quieter = await render(scene("One", -12), "3.mp4");
  assert.deepEqual(quieter.packets, first.packets);
  assert.notDeepEqual(quieter.sound, first.sound);
});
