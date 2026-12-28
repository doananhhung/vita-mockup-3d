import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { showcaseSchema, renderShowcase } from "../dist/index.js";
import { locateRows } from "../dist/showcase/tracker.mjs";
import { ClipCache } from "../dist/showcase/cache.js";

const dir = (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vita showcase "));
  t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 }));
  return d;
};
const config = () => ({
  source: "screen.mp4",
  sourceEnd: 1,
  width: 270,
  height: 480,
  fps: 30,
  pad: [0, 0, 0],
  background: ["002030", "204060"],
  shots: [
    {
      id: "title",
      frames: 15,
      phones: [],
      copy: [{ at: "middle", value: "One", size: 44, color: "ffffff" }],
    },
    {
      id: "detail",
      frames: 18,
      phones: [
        {
          id: "left",
          start: 0,
          poses: [
            [0, 0, -3, 0, 1],
            [1, 0, 3, 0, 1],
          ],
        },
      ],
      card: {
        device: "left",
        width: 0.72,
        begin: 0,
        end: 0.6,
        region: [0.1, 0.31, 0.8, 0.2],
      },
    },
  ],
});
function source(folder, pattern = "testsrc2") {
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    pattern + "=size=240x480:rate=24:duration=1",
    "-pix_fmt",
    "yuv420p",
    "-c:v",
    "libx264",
    path.join(folder, "screen.mp4"),
  ]);
}
test("strict input, no injected rows or conflicting tracks", () => {
  const a = config(),
    c = a.shots[1].card;
  a.shots[0].copy[0].delay = -0.2;
  assert.ok(showcaseSchema.safeParse(a).success);
  for (const extra of [
    { rows: {} },
    {
      follow: { time: 0, visible: [0, 1] },
      track: [{ time: 0, rect: c.region }],
    },
    { region: [0, 0.8, 0.3, 0.4] },
  ]) {
    const b = structuredClone(a);
    Object.assign(b.shots[1].card, extra);
    assert.equal(showcaseSchema.safeParse(b).success, false);
  }
  assert.equal(showcaseSchema.safeParse({ ...a, width: 271 }).success, false);
  const p = spawnSync(
    process.execPath,
    ["dist/cli.js", "showcase", "check", "missing.json", "out"],
    { encoding: "utf8" },
  );
  assert.equal(p.status, 1);
  assert.equal(JSON.parse(p.stderr).code, "CONFIG");
});
test("vertical tracking hides missing and ambiguous frames and reacquires", () => {
  const w = 96,
    h = 240,
    b = Buffer.alloc(w * h * 7);
  const row = (i, y) => {
    for (let j = 0; j < 48; j++)
      for (let x = 0; x < w; x++)
        b[(i * h + y + j) * w + x] = (x * j * 13 + j * j * 71) % 255;
  };
  row(0, 60);
  row(1, 52);
  row(3, 40);
  row(3, 140);
  row(4, 48);
  row(5, 45);
  row(6, 42);
  const r = locateRows(b, w, h, [0.1, 0.25, 0.8, 0.2], [0, 1], 0, 0, 6);
  assert.deepEqual(
    [...r.points.values()].map((y) => Math.round(y * h)),
    [60, 52, 48, 45, 42],
  );
  assert.ok(r.events.some((e) => e.reason === "reacquired"));
  assert.throws(
    () =>
      locateRows(
        Buffer.alloc(b.length),
        w,
        h,
        [0.1, 0.25, 0.8, 0.2],
        [0, 1],
        0,
        0,
        6,
      ),
    /detail/i,
  );
});
test("cache respects byte limit, skips unmanaged files and supports opt out", async (t) => {
  const d = dir(t),
    file = path.join(d, "owner.mp4");
  fs.writeFileSync(file, "12345");
  const c = new ClipCache(d, 5, []);
  await c.store("a".repeat(64), file);
  await c.store("b".repeat(64), file);
  c.trim();
  assert.equal(fs.readdirSync(d).length, 2);
  assert.equal(fs.readFileSync(file, "utf8"), "12345");
  assert.equal(
    await new ClipCache(d, 0, []).restore("a".repeat(64), file),
    false,
  );
});
test("check, preview, full render, edit, corruption, changed source and errors", async (t) => {
  const d = dir(t),
    opts = { outputDir: d, baseDir: d },
    a = config();
  await assert.rejects(renderShowcase(a, opts), { code: "SOURCE" });
  source(d);
  const bad = config();
  bad.shots[1].card.device = "unknown";
  await assert.rejects(renderShowcase(bad, opts), { code: "LAYOUT" });
  const plan = await renderShowcase(a, opts);
  assert.equal(plan.video, undefined);
  const preview = await renderShowcase(a, { ...opts, mode: "preview" });
  assert.equal(preview.count, 18);
  assert.ok(fs.existsSync(preview.sheet));
  const render = () => renderShowcase(a, { ...opts, mode: "render" });
  const v1 = await render();
  assert.equal(v1.count, 33);
  assert.deepEqual(
    v1.stats.map((s) => s.reuse),
    [false, true],
  );
  a.shots[0].copy[0].value = "Two";
  const v2 = await render();
  assert.ok(v2.stats.every((s) => s.reuse));
  assert.notEqual(v1.video, v2.video);
  assert.ok(!fs.readFileSync(v1.video).equals(fs.readFileSync(v2.video)));
  const cache = path.join(d, ".cache", "showcase-v1");
  fs.writeFileSync(path.join(cache, fs.readdirSync(cache)[0]), "broken");
  const fixed = await render();
  assert.equal(fixed.stats.filter((s) => s.reuse).length, 1);
  assert.ok(fixed.warnings.some((w) => w.includes("Corrupt")));
  source(d, "testsrc");
  assert.ok((await render()).stats.every((s) => !s.reuse));
  assert.equal(a.source, "screen.mp4");
  assert.ok(!fs.readdirSync(d).some((s) => s.startsWith(".building")));
});
