import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { renderShowcase, validateSequence, renderSequence, deliverSequence } from "../dist/index.js";

let dir;
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vita card "));
  execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1080x2340:rate=30:duration=2",
    "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", path.join(dir, "screen.mp4"),
  ]);
});
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));

/** A phone that turns slowly, with a card over the whole width of the recording unless `inset` is given. */
const shot = (id, inset = 0, card = {}) => ({
  id,
  frames: 24,
  phones: [{ id: "main", start: 0, poses: [[0, 0, -6, 0, 1], [1, 3, 8, 0, 1]] }],
  copy: [{ at: "top", value: "Hi", size: 36, color: "ffffff" }],
  card: { device: "main", region: [inset, 0.86, 1 - 2 * inset, 0.11], width: 0.9, begin: 0.1, end: 0.7, ...card },
});
const ad = (...shots) => ({
  width: 270, height: 480, fps: 30, source: "screen.mp4", sourceEnd: 2,
  pad: [0, 0, 0], background: ["002030", "204060"], shots,
});
const run = (input, mode = "check") => renderShowcase(input, { mode, baseDir: dir, outputDir: path.join(dir, "out"), cacheMiB: 0 });
const failure = async (promise) => {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  assert.fail("Expected a failure");
};

test("check finds a card at the display edge, names every bad shot and changes only those", async () => {
  const input = ad(shot("good", 0.03), shot("edge"), shot("wide", 0.03, { width: 0.2 }));
  const e = await failure(run(input));
  assert.equal(e.code, "CARD");
  assert.deepEqual(e.issues.map((i) => i.shot), ["edge", "wide"]);
  const [edge, wide] = e.issues;
  assert.ok(["CORNER_HIDDEN", "OUTSIDE_PICTURE"].includes(edge.reason));
  assert.equal(typeof edge.measured, "number");
  assert.equal(typeof edge.limit, "number");
  assert.match(e.message, /Shot "edge", frame \d+/);
  assert.match(e.message, /fails for the same reason twice/);
  assert.equal(wide.reason, "TOO_WIDE");
  assert.ok(wide.suggestion.width > 0.2);
  assert.equal(wide.suggestion.region, undefined);
  // The suggested values work as they are, in the check and in a real render.
  for (const { shot: id, suggestion } of e.issues) Object.assign(input.shots.find((s) => s.id === id).card, suggestion);
  await run(input);
  input.shots.shift();
  assert.equal((await run(input, "render")).count, 48);
});

test("rendering fails in the same frame and with the same report as the check", async () => {
  const input = ad(shot("fine", 0.03), shot("edge"), shot("other"));
  const checked = await failure(run(input));
  const drawn = await failure(run(input, "preview"));
  assert.equal(drawn.code, "CARD");
  assert.equal(drawn.issues.length, 2);
  assert.deepEqual(drawn.issues, checked.issues);
  assert.match(drawn.cause.message, /Shot "edge"/);
});

test("a card with no small repair says so instead of suggesting one", async () => {
  const input = ad(shot("tiny", 0.03, { safe: [0.4, 0.4, 0.1, 0.02] }));
  const e = await failure(run(input));
  assert.equal(e.issues[0].reason, "NO_ROOM");
  assert.equal(e.issues[0].suggestion, undefined);
  assert.match(e.message, /No checked change/);
});

test("a manual track is repaired as a whole", async () => {
  const input = ad(shot("track", 0, {
    track: [{ time: 0, rect: [0, 0.5, 1, 0.1] }, { time: 1, rect: [0, 0.4, 1, 0.1] }],
  }));
  const e = await failure(run(input));
  assert.equal(e.issues[0].suggestion.track.length, 2);
  Object.assign(input.shots[0].card, e.issues[0].suggestion);
  await run(input);
});

test("the command line prints the issues as data", () => {
  fs.writeFileSync(path.join(dir, "ad.json"), JSON.stringify(ad(shot("edge"))));
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const r = spawnSync(process.execPath, [cli, "showcase", "check", "ad.json", "cli-out"], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stderr);
  assert.equal(out.code, "CARD");
  assert.equal(out.issues[0].shot, "edge");
  assert.equal(out.issues[0].suggestion.region.length, 4);
});

test("sequence validation reports hidden and clipped popouts before rendering", async () => {
  const scene = (rect) => ({
    schemaVersion: "sequence/v1",
    resolution: { width: 270, height: 480 },
    fps: 10,
    background: { type: "solid", rgb: [0, 32, 48] },
    shots: [{
      id: "undo", kind: "device", durationSec: 1, screenSegment: { path: "screen.mp4" },
      popout: { rect, startSec: 0, endSec: 1, scale: 1.1 },
    }],
  });
  const popout = async (rect) => (await validateSequence(scene(rect), dir)).issues.filter((i) => i.code.startsWith("POPOUT"));
  const [hidden] = await popout([0, 0, 1, 0.1]);
  assert.equal(hidden.level, "error");
  assert.match(hidden.message, /no visible popout.*Checked change/s);
  const rect = JSON.parse(/popout\.rect to (\[.*?\])/.exec(hidden.message)[1]);
  assert.deepEqual(await popout(rect), []);
  await assert.rejects(
    renderSequence({ scene: scene([0, 0, 1, 0.1]), root: dir, outputPath: path.join(dir, "x.mp4"), cacheDir: path.join(dir, "cuts") }),
    /no visible popout.*Checked change/s,
  );
  // A tap at the edge would fall outside the smaller rectangle, so that change is not offered.
  const tapped = scene([0, 0, 1, 0.1]);
  tapped.shots[0].popout.tap = { anchor: "card", timeSec: 0.4, point: [0, 0] };
  const [kept] = (await validateSequence(tapped, dir)).issues.filter((i) => i.code === "POPOUT_HIDDEN");
  assert.match(kept.message, /No checked change/);
});

test("delivery names every hidden popout in one failure and the command line exits with an error", async () => {
  const cut = (id) => ({
    id, kind: "device", durationSec: 0.5, screenSegment: { path: "screen.mp4", startSec: id === "one" ? 0 : 1 },
    popout: { rect: [0, 0, 1, 0.1], startSec: 0, endSec: 0.5, scale: 1.1 },
  });
  const scene = {
    schemaVersion: "sequence/v1", resolution: { width: 270, height: 480 }, fps: 10,
    background: { type: "solid", rgb: [0, 32, 48] }, shots: [cut("one"), cut("two")],
  };
  const e = await failure(deliverSequence({ scene, root: dir, directory: path.join(dir, "delivered"), cacheDir: path.join(dir, "cuts2") }));
  assert.match(e.message, /one: no visible popout[^]*two: no visible popout/);
  fs.writeFileSync(path.join(dir, "seq.json"), JSON.stringify(scene));
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const r = spawnSync(process.execPath, [cli, "sequence", "validate", "seq.json"], { cwd: dir, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /POPOUT_HIDDEN/);
});
