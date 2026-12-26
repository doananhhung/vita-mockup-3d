// `renderFinal` is the one way to a video that may be called finished, and stopping a render leaves nothing behind.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, statfsSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { approveScene, confirmRecordings, renderFinal, renderVideo } from "../dist/index.js";
import { ffmpeg, freshDir } from "./helpers.mjs";

const dir = freshDir("final");
const file = (name) => path.join(dir, name).replaceAll("\\", "/");
const clip = file("app.mp4");
ffmpeg(["-f", "lavfi", "-i", "color=c=0x181820:s=270x584:r=20:d=3", "-vf",
  "drawbox=x=0:y=0:w=270:h=584:color=0x203040:t=fill:enable='gte(t,1)',drawbox=x=20:y=60:w=230:h=80:color=0x30D080:t=fill:enable='gte(t,1)'", "-pix_fmt", "yuv420p", clip]);
const SAVED = { id: "saved", kind: "result", startSec: 1.05, rect: [20, 60, 230, 80] };
const plain = {
  schemaVersion: "2.0", deviceId: "iphone-18-pro-max", resolution: { width: 136, height: 240 }, fps: 10, background: { type: "solid", rgb: [200, 210, 220] },
  shots: [{ id: "one", durationSec: 3, motion: { preset: "tilt_settle" }, screenSegment: { path: clip } }],
};
const listed = await confirmRecordings({ ...plain, recordings: [{ path: clip, moments: [SAVED] }] });
let n = 0;
const final = (scene, options = {}) => renderFinal({ scene, outputPath: file(`v${++n}.mp4`), cacheDir: file("cache"), ...options });
const temporary = (where) => readdirSync(where, { recursive: true }).filter((name) => /\.tmp|\.vita-/.test(String(name)));

test("only a video that passed every check is called verified", async () => {
  const done = await final(listed);
  assert.equal(done.ok, true, JSON.stringify(done.critique?.issues));
  assert.deepEqual([done.acceptance.status, done.acceptance.reasons, done.acceptance.purpose], ["verified", [], "feature_demo"]);
  assert.equal(done.acceptance.outputSha256, createHash("sha256").update(readFileSync(done.outputPath)).digest("hex"));
  assert.match(done.acceptance.build.fingerprint, /^[0-9a-f]{64}$/);
});

test("a recording that nobody described cannot become a final video by saying nothing", async () => {
  const refused = await final(plain);
  assert.deepEqual([refused.ok, refused.blockedBy], [false, "critique"]);
  assert.ok(refused.critique.issues.some((issue) => issue.code === "PURPOSE_NOT_STATED" && issue.severity === "error"));
  const promised = await final({ ...plain, purpose: "feature_demo" });
  assert.ok(promised.critique.issues.some((issue) => issue.code === "MOMENT_MISSING"));
  const tutorial = await final({ ...listed, purpose: "tutorial" });
  assert.match(tutorial.critique.issues.find((issue) => issue.code === "MOMENT_MISSING").message, /what the user does/);
  const noPlace = await final({ ...listed, recordings: [{ ...listed.recordings[0], moments: [{ id: "saved", kind: "result", startSec: 1.05 }] }] });
  assert.ok(noPlace.critique.issues.some((issue) => issue.code === "MOMENT_WITHOUT_PLACE"));
  const mood = await final({ ...plain, purpose: "mood" });
  assert.deepEqual([mood.ok, mood.acceptance.status, mood.acceptance.purpose], [true, "verified", "mood"]);
});

test("what was left out is said to be left out", async () => {
  const [skipped, draft] = [await final(plain, { skipCritique: true }), await final(plain, { draft: true })];
  assert.deepEqual([skipped.acceptance.status, draft.acceptance.status], ["bypassed", "draft"]);
  assert.ok(skipped.acceptance.reasons.length > 0 && draft.acceptance.reasons.length > 0);
  const old = await final({ resolution: { width: 136, height: 240 }, fps: 10, durationSec: 1, motion: { archetype: "keyframes", keyframes: [0, 1].map((timeSec) => ({ timeSec, deviceRotationDeg: [0, 0, 0], cameraPosition: [0, 0, 0.36], cameraTarget: [0, 0, 0] })) } });
  assert.equal(old.acceptance?.status ?? old.blockedBy, "unverified");
});

test("an approval counts for programs as it does on the command line", async () => {
  const approval = await approveScene(listed);
  const blue = { ...listed, background: { type: "solid", rgb: [190, 205, 230] } };
  const refused = await final(blue, { approval });
  assert.deepEqual([refused.ok, refused.blockedBy, existsSync(file(`v${n}.mp4`))], [false, "approval", false]);
  const done = await final(blue, { approval, allow: ["background"] });
  assert.deepEqual([done.ok, done.acceptance.approval.changedParts], [true, ["background"]]);
  await assert.rejects(final(blue, { allow: ["background"] }), /needs an approval/);
});

/** Names of the processes this program has started and that still run. */
const children = () => {
  const list = process.platform === "win32"
    ? execFileSync("powershell", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter 'ParentProcessId=${process.pid}' | ForEach-Object Name`], { encoding: "utf8" })
    : execFileSync("ps", ["-o", "comm=", "--ppid", String(process.pid)], { encoding: "utf8" });
  return list.split("\n").map((name) => name.trim()).filter((name) => /ffmpeg|ffprobe/.test(name));
};

test("a stopped render ends its work and leaves no output and no half-written file", { timeout: 100000 }, async () => {
  const long = { ...listed, resolution: { width: 360, height: 640 }, shots: [{ ...listed.shots[0], durationSec: 4 }] };
  for (const [name, afterMs, runtime] of [["while workers draw 3D", 600, { workerCount: 3 }], ["on one core", 600, { workerCount: 1 }], ["while encoding", 60, { workerCount: 3 }]]) {
    const cacheDir = file(`cache-${name.replaceAll(" ", "-")}`);
    if (name === "while encoding") await renderVideo({ scene: long, outputPath: file("warm.mp4"), cacheDir, runtime: { ...runtime, enableStep2Cache: false } });
    const stop = new AbortController();
    const started = performance.now();
    const work = renderVideo({ scene: long, outputPath: file("stopped.mp4"), cacheDir, runtime: { ...runtime, enableStep2Cache: false }, signal: stop.signal });
    // Encoding has begun once its output file is there.
    if (name === "while encoding") while (!readdirSync(dir).some((entry) => entry.startsWith(".vita-"))) await new Promise((resolve) => setTimeout(resolve, 10));
    setTimeout(() => stop.abort(new Error("enough")), afterMs);
    await assert.rejects(work, /^Error: enough$/, name);
    assert.ok(performance.now() - started < 60000);
    assert.deepEqual([existsSync(file("stopped.mp4")), temporary(dir), children()], [false, [], []], name);
    // What had been drawn is good: the next render uses it.
    const next = await renderVideo({ scene: long, outputPath: file("stopped.mp4"), overwrite: true, cacheDir, draft: false, runtime });
    assert.equal(next.outputTotalFrames, 40);
    rmSync(file("stopped.mp4"));
  }
});

test("a drawing thread that dies is reported, leaves nothing behind, and does not spoil the next render", { timeout: 100000 }, async (t) => {
  const long = { ...listed, resolution: { width: 360, height: 640 }, shots: [{ ...listed.shots[0], durationSec: 4 }] };
  const on = Worker.prototype.on;
  t.after(() => { Worker.prototype.on = on; });
  for (const [pass, afterMs] of [["pass1", 600], ["pass2", 300]]) {
    let killed = 0;
    // Ends the first thread of this pass from outside, as running out of memory would.
    Worker.prototype.on = function (event, listener) {
      if (event === "exit" && killed === 0) {
        killed++;
        setTimeout(() => this.terminate(), afterMs);
      }
      return on.call(this, event, listener);
    };
    const options = { scene: long, outputPath: file("dead.mp4"), cacheDir: file("dead-cache"), runtime: { workerCount: 3, enableStep2Cache: false } };
    await assert.rejects(renderVideo(options), new RegExp(`${pass === "pass1" ? "Pass 1" : "Pass 2"} worker exited unexpectedly`), pass);
    Worker.prototype.on = on;
    assert.deepEqual([killed, existsSync(file("dead.mp4")), temporary(dir), children()], [1, false, [], []], pass);
    assert.equal((await renderVideo({ ...options, outputPath: file("alive.mp4"), overwrite: true })).outputTotalFrames, 40);
  }
});

test("a render that was stopped before it began does nothing, and another one is not disturbed", async () => {
  await assert.rejects(renderVideo({ scene: listed, outputPath: file("never.mp4"), signal: AbortSignal.abort(new Error("no")) }), /no/);
  const stop = new AbortController();
  const [first, second] = [1, 2].map((i) => renderVideo({ scene: listed, outputPath: file(`par${i}.mp4`), cacheDir: file(`par${i}`), ...(i === 1 ? { signal: stop.signal } : {}) }));
  stop.abort(new Error("first only"));
  await assert.rejects(first, /first only/);
  assert.equal((await second).outputTotalFrames, 30);
});

test("the file of a program that was killed long ago is cleared, a fresh one is not", async () => {
  const [old, fresh] = ["a.tmp-1-x.mp4", "b.tmp-1-x.mp4"].map((name) => file(`cache/step2/${name}`));
  await renderVideo({ scene: listed, outputPath: file("fill.mp4"), cacheDir: file("cache"), runtime: { enableStep2Cache: true } });
  for (const name of [old, fresh]) writeFileSync(name, "x");
  const longAgo = new Date(Date.now() - 25 * 3600 * 1000);
  utimesSync(old, longAgo, longAgo);
  await renderVideo({ scene: listed, outputPath: file("fill2.mp4"), cacheDir: file("cache"), runtime: { enableStep2Cache: true } });
  assert.deepEqual([existsSync(old), existsSync(fresh)], [false, true]);
});

test("Ctrl+C on the command line leaves nothing behind", { skip: process.platform === "win32" && "Windows cannot send it to one process" }, async () => {
  const scene = file("long.json");
  writeFileSync(scene, JSON.stringify({ ...listed, resolution: { width: 540, height: 960 }, shots: [{ ...listed.shots[0], durationSec: 6 }] }));
  const proc = spawn(process.execPath, ["dist/cli.js", "render", "--scene", scene, "--out", file("ctrl.mp4"), "--cache-dir", file("cache-ctrl"), "--skip-critique"], { stdio: ["ignore", "ignore", "pipe"] });
  let said = "";
  proc.stderr.on("data", (chunk) => (said += chunk));
  setTimeout(() => proc.kill("SIGINT"), 1500);
  const code = await new Promise((resolve) => proc.on("exit", resolve));
  assert.notEqual(code, 0);
  assert.match(said, /Stopped by SIGINT/);
  assert.deepEqual([existsSync(file("ctrl.mp4")), temporary(dir).filter((name) => !String(name).includes("b.tmp-1-x"))], [false, []]);
});

test("a full disk is reported and leaves no output and no half-written file", { skip: !process.env.VITA_SMALL_DISK && "needs a small disk in VITA_SMALL_DISK" }, async () => {
  const disk = process.env.VITA_SMALL_DISK;
  const big = { ...listed, resolution: { width: 1080, height: 1920 } };
  const nothingLeft = (what) => new RegExp(`No space left on the disk.*${what} in "${disk}[^"]*": 0 MB free.*VITA_CACHE_DIR`);
  // Next to nothing is left.
  writeFileSync(path.join(disk, "filler"), Buffer.alloc(statfsSync(disk).bavail * statfsSync(disk).bsize - 4096));
  const outputPath = path.join(disk, "full.mp4");
  await assert.rejects(renderVideo({ scene: big, outputPath, cacheDir: file("cache-full") }), nothingLeft("output"));
  assert.deepEqual([existsSync(outputPath), temporary(disk), children()], [false, [], []]);
  // The cache is also where workers leave their frames. What did fit is whole, so with room again it is used.
  const cacheDir = path.join(disk, "cache");
  const made = file("room.mp4");
  await assert.rejects(renderVideo({ scene: big, outputPath: made, cacheDir }), nothingLeft("cache"));
  assert.deepEqual([existsSync(made), temporary(disk), children()], [false, [], []]);
  rmSync(path.join(disk, "filler"));
  await renderVideo({ scene: { ...big, resolution: { width: 136, height: 240 } }, outputPath: made, cacheDir });
  assert.ok(existsSync(made));
  for (const entry of readdirSync(disk)) rmSync(path.join(disk, entry), { recursive: true });
});
