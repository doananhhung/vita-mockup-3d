// Outputs appear only when complete and never replace anything without overwrite.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { link } from "node:fs/promises";
import { Pass1Cache, renderContactSheet, renderPreview, renderVideo } from "../dist/index.js";
import { verifyOutput } from "../dist/media/ffmpeg.js";
import { commitFile } from "../dist/media/publish.js";
import { ffprobeJson, freshDir, frontalScene, makeClip, renderInChild } from "./helpers.mjs";

const dir = freshDir("publish");
const cacheDir = path.join(dir, "cache");
const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");
const clip = makeClip(path.join(dir, "clip.mp4"), { width: 120, height: 260, frames: 10, paint: () => [90, 90, 90] });
const OLD = "the previous file";

/** A folder of its own, so leftovers are easy to see. */
function folder(name, files = {}) {
  const at = path.join(dir, name);
  mkdirSync(at, { recursive: true });
  for (const [file, content] of Object.entries(files)) writeFileSync(path.join(at, file), content);
  return { at, path: (file) => path.join(at, file), list: () => readdirSync(at).sort() };
}

const small = (extra = {}) => frontalScene({ resolution: { width: 180, height: 320 }, ...extra });
const video = (outputPath, extra = {}) => ({ scene: small(), outputPath, cacheDir, ...extra });
const noHardLinks = async () => {
  throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
};

for (const [label, fsOps] of [["with hard links", undefined], ["without hard links", { link: noHardLinks }]]) {
  test(`commit ${label}: publishes a new file and refuses a taken name`, async () => {
    const f = folder(`commit ${label}`, { "temp": "new", "taken": OLD });
    const { rename } = await import("node:fs/promises");
    const ops = fsOps && { ...fsOps, rename };
    await assert.rejects(commitFile(f.path("temp"), f.path("taken"), false, ops), /already exists.*overwrite/s);
    assert.equal(readFileSync(f.path("taken"), "utf8"), OLD);
    await commitFile(f.path("temp"), f.path("fresh"), false, ops);
    assert.equal(readFileSync(f.path("fresh"), "utf8"), "new");
  });
}

test("commit with overwrite replaces a file but never a directory or a link to one", async () => {
  const f = folder("commit-overwrite", { temp: "new", old: OLD });
  await commitFile(f.path("temp"), f.path("old"), true);
  assert.equal(readFileSync(f.path("old"), "utf8"), "new");

  writeFileSync(f.path("temp"), "new");
  mkdirSync(f.path("folder"));
  symlinkSync(f.path("folder"), f.path("link"), "junction");
  for (const target of ["folder", "link"]) {
    await assert.rejects(commitFile(f.path("temp"), f.path(target), true), /is a directory/);
  }
  assert.deepEqual(readdirSync(f.path("folder")), []);
});

test("an existing output is refused before rendering and left untouched", async () => {
  const f = folder("existing", { "out.mp4": OLD });
  await assert.rejects(renderVideo(video(f.path("out.mp4"))), /already exists.*overwrite: true/s);
  assert.equal(readFileSync(f.path("out.mp4"), "utf8"), OLD);
  assert.deepEqual(f.list(), ["out.mp4"]);
});

test("overwrite replaces the old file with a complete video and leaves nothing else", async () => {
  const f = folder("overwrite", { "out.mp4": OLD });
  await renderVideo(video(f.path("out.mp4"), { overwrite: true }));
  assert.equal(ffprobeJson(f.path("out.mp4"), ["-count_frames"]).streams[0].nb_read_frames, "10");
  assert.deepEqual(f.list(), ["out.mp4"]);
});

test("a one-frame video passes verification", async () => {
  const f = folder("one-frame");
  await renderVideo(video(f.path("out.mp4"), { scene: small({ durationSec: 0.1 }) }));
  assert.equal(ffprobeJson(f.path("out.mp4"), ["-count_frames"]).streams[0].nb_read_frames, "1");
});

test("a one-frame Matroska file passes verification although it reports another frame rate", async () => {
  const f = folder("one-frame-mkv");
  await renderVideo(video(f.path("out.mkv"), { scene: small({ fps: 1, durationSec: 1 }) }));
  assert.deepEqual(f.list(), ["out.mkv"]);
});

test("a failed render leaves the old file untouched and no temporary file", async () => {
  const f = folder("failed", { "out.mp4": OLD });
  // A turning phone, so the composite loop reads a new Pass 1 frame each time.
  const scene = { ...small(), motion: { archetype: "turntable_360" } };
  const report = await renderInChild(dir, { failAtRead: 4, options: video(f.path("out.mp4"), { scene, overwrite: true }) });
  assert.match(report.message, /injected failure/);
  assert.equal(readFileSync(f.path("out.mp4"), "utf8"), OLD);
  assert.deepEqual(f.list(), ["out.mp4"]);
});

test("a file that appears while rendering is not replaced", async () => {
  const f = folder("race");
  const outcome = renderVideo(video(f.path("out.mp4"), { scene: small({ durationSec: 4 }) })).then(
    () => null,
    (err) => err,
  );
  // The temporary file shows that the encoder is running.
  while (!f.list().some((name) => name.startsWith(".vita-"))) await new Promise((r) => setTimeout(r, 2));
  writeFileSync(f.path("out.mp4"), OLD);
  assert.match((await outcome)?.message ?? "render succeeded", /already exists/);
  assert.equal(readFileSync(f.path("out.mp4"), "utf8"), OLD);
  assert.deepEqual(f.list(), ["out.mp4"]);
});

test("the screen clip cannot be the output, even with overwrite", async () => {
  const before = readFileSync(clip);
  const scene = small({ screenClip: { path: clip } });
  await assert.rejects(renderVideo(video(clip, { scene, overwrite: true })), /also an input/);
  assert.deepEqual(readFileSync(clip), before);
});

// FFmpeg reads "file:x" and x alike, so the guard must too.
test("the screen clip cannot be overwritten through a file: path or for a still image", async () => {
  const before = readFileSync(clip);
  const scene = small({ screenClip: { path: `file:${clip}` } });
  for (const render of [renderVideo, renderPreview, renderContactSheet]) {
    await assert.rejects(render({ scene, outputPath: clip, cacheDir, overwrite: true }), /also an input/);
  }
  assert.deepEqual(readFileSync(clip), before);
});

test("a clip name that starts like an option, or holds %d, is read as a file", async () => {
  const f = folder("odd 100%d names", { "-x.mp4": readFileSync(clip) });
  const cwd = process.cwd();
  process.chdir(f.at);
  try {
    await renderVideo(video("out.mp4", { scene: small({ screenClip: { path: "-x.mp4" } }) }));
    await renderPreview({ scene: small({ screenClip: { path: "file:-x.mp4" } }), outputPath: "out.png" });
  } finally {
    process.chdir(cwd);
  }
  assert.deepEqual(f.list(), ["-x.mp4", "out.mp4", "out.png"]);
});

test("a missing screen clip is reported as screenClip.path", async () => {
  const f = folder("missing-clip");
  const scene = small({ screenClip: { path: f.path("nope.mp4") } });
  await assert.rejects(renderVideo(video(f.path("out/out.mp4"), { scene })), /^Error: screenClip\.path: ".*nope\.mp4" does not exist/);
  assert.deepEqual(f.list(), [], "nothing may be created, not even the output folder");
});

test("a recording that was cut off is named, with the reason", async () => {
  const f = folder("cut-off");
  writeFileSync(f.path("half.mp4"), Buffer.alloc(4000, 7));
  await assert.rejects(renderVideo(video(f.path("out.mp4"), { scene: small({ screenClip: { path: f.path("half.mp4") } }) })), /half\.mp4" cannot be read; the file is damaged, incomplete/);
  assert.deepEqual(f.list(), ["half.mp4"]);
});

test("a directory as outputPath is refused", async () => {
  const f = folder("directory.mp4");
  await assert.rejects(renderVideo(video(f.at, { overwrite: true })), /is a directory/);
});

for (const [name, render] of [["preview", renderPreview], ["contact sheet", renderContactSheet]]) {
  test(`${name}: refuses an existing file unless overwrite is set`, async () => {
    const f = folder(name, { "out.png": OLD });
    const options = { scene: small(), outputPath: f.path("out.png") };
    await assert.rejects(render(options), /already exists/);
    assert.equal(readFileSync(f.path("out.png"), "utf8"), OLD);
    const result = await render({ ...options, overwrite: true });
    assert.equal(ffprobeJson(f.path("out.png")).streams[0].width, result.width);
    assert.deepEqual(f.list(), ["out.png"]);
  });
}

test("verification rejects an output that is not what was rendered", async () => {
  await assert.rejects(
    verifyOutput(clip, { width: 120, height: 260, frames: 11, fps: 10, hasAudio: true }),
    /decoded frame count is 10, expected 11; audio is false, expected true/,
  );
  const f = folder("truncated", { "cut.mp4": readFileSync(clip).subarray(0, 300) });
  await assert.rejects(verifyOutput(f.path("cut.mp4"), { width: 120, height: 260, frames: 10 }), /cannot be read back/);
});

test("CLI render needs --overwrite to replace a file", () => {
  const f = folder("cli");
  writeFileSync(f.path("scene.json"), JSON.stringify(small({ durationSec: 0.2 })));
  writeFileSync(f.path("out.mp4"), OLD);
  const run = (...extra) =>
    execFileSync(process.execPath, [cli, "render", "--scene", f.path("scene.json"), "--out", f.path("out.mp4"), ...extra], {
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, VITA_CACHE_DIR: cacheDir },
    });
  assert.throws(() => run(), (err) => /already exists.*--overwrite/s.test(err.stderr));
  assert.equal(readFileSync(f.path("out.mp4"), "utf8"), OLD);
  run("--overwrite");
  assert.ok(existsSync(f.path("out.mp4")) && readFileSync(f.path("out.mp4")).length > 1000);
});

const refused = (code) => async () => {
  throw Object.assign(new Error(code), { code });
};

test("a target that cannot be replaced is named, with the reason", async () => {
  const f = folder("locked", { temp: "new", old: OLD });
  await assert.rejects(
    commitFile(f.path("temp"), f.path("old"), true, { link, rename: refused("EPERM") }),
    /outputPath: ".*old" cannot be replaced \(EPERM\).*open in another program/s,
  );
  assert.equal(readFileSync(f.path("old"), "utf8"), OLD);
});

test("without hard links, a failed rename removes only an empty placeholder", async () => {
  const f = folder("placeholder", { temp: "new" });
  await assert.rejects(commitFile(f.path("temp"), f.path("out"), false, { link: noHardLinks, rename: refused("EIO") }), /EIO/);
  assert.deepEqual(f.list(), ["temp"]);
  // Another process writes to the name between our placeholder and our rename.
  const overtaken = async (_from, to) => {
    writeFileSync(to, "theirs");
    await refused("EIO")();
  };
  await assert.rejects(commitFile(f.path("temp"), f.path("out"), false, { link: noHardLinks, rename: overtaken }), /EIO/);
  assert.equal(readFileSync(f.path("out"), "utf8"), "theirs");
});

test("unsupported containers and odd sizes are refused before anything is created", async () => {
  const f = folder("refused-early");
  for (const name of ["new/out.webm", "new/out.ts", "new/out"]) {
    await assert.rejects(renderVideo(video(f.path(name))), /outputPath: .* must end in \.mp4, \.mov or \.mkv/);
  }
  const odd = small({ resolution: { width: 181, height: 320 } });
  await assert.rejects(renderVideo(video(f.path("new/out.mp4"), { scene: odd })), /resolution\.width \(181\) must be even/);
  assert.deepEqual(f.list(), []);
});

test("a cache that cannot be trimmed does not discard the finished video", async () => {
  const f = folder("budget");
  class FailingBudget extends Pass1Cache {
    async enforceDiskBudget() {
      throw new Error("cache folder is locked");
    }
  }
  const cache = new FailingBudget(cacheDir, 1 << 26, 1 << 26);
  await renderVideo(video(f.path("out.mp4"), { cache }));
  assert.deepEqual(f.list(), ["out.mp4"]);
});

test("a link that points nowhere counts as an existing output before anything is rendered", async () => {
  const f = folder("dangling");
  symlinkSync(f.path("nowhere"), f.path("out.mp4"), "junction");
  class NoRendering extends Pass1Cache {
    async probe() {
      throw new Error("rendering started");
    }
  }
  const cache = new NoRendering(cacheDir, 1 << 26, 1 << 26);
  await assert.rejects(renderVideo(video(f.path("out.mp4"), { cache })), /already exists/);
});

// FFmpeg exits successfully in each case, so only reading the output back can catch it.
for (const [kind, breakOutput, name, message] of [
  ["video", "fewer frames", "out.mp4", /decoded frame count is 5, expected 10/],
  ["video", "other frame rate", "out.mp4", /wrong: .*frame rate is [0-9.]+, expected 10/],
  ["preview", "other size", "out.png", /width is 10, expected 180/],
  ["contact-sheet", "other size", "out.png", /width is 10, expected/],
]) {
  test(`${kind} with ${breakOutput} is not published`, async () => {
    const f = folder(`broken ${kind} ${breakOutput}`, { [name]: OLD });
    const options = { scene: small(), outputPath: f.path(name), cacheDir, overwrite: true };
    const report = await renderInChild(dir, { kind, breakOutput, options });
    assert.match(report.message ?? "render succeeded", message);
    assert.equal(readFileSync(f.path(name), "utf8"), OLD);
    assert.deepEqual(f.list(), [name]);
  });
}

test("a screen decoder that fails is reported with FFmpeg's message", async () => {
  const f = folder("decoder-fails");
  const scene = small({ screenClip: { path: clip } });
  const report = await renderInChild(dir, { breakDecode: true, options: video(f.path("out.mp4"), { scene }) });
  assert.match(report.message ?? "render succeeded", /FFmpeg decode exited[\s\S]*no_such_filter/);
  assert.deepEqual(f.list(), []);
});

for (const command of ["preview", "contact-sheet"]) {
  test(`CLI ${command} needs --overwrite to replace a file`, () => {
    const f = folder(`cli ${command}`, { "scene.json": JSON.stringify(small({ durationSec: 0.2 })), "out.png": OLD });
    const run = (...extra) =>
      execFileSync(process.execPath, [cli, command, "--scene", f.path("scene.json"), "--out", f.path("out.png"), ...extra], {
        encoding: "utf8",
        stdio: "pipe",
        env: { ...process.env, VITA_CACHE_DIR: cacheDir },
      });
    assert.throws(() => run(), (err) => /already exists.*--overwrite/s.test(err.stderr));
    assert.equal(readFileSync(f.path("out.png"), "utf8"), OLD);
    run("--overwrite");
    assert.ok(readFileSync(f.path("out.png")).length > 1000);
  });
}
