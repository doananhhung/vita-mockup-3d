import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fitClip, handoffScene } from "../dist/index.js";

test("safe fit keeps every source pixel and insets both axes, including fold displays", () => {
  for (const [width,height] of [[1320,2868],[1440,3120],[2048,1442],[1080,1610]]) {
    for (const source of [{width:880,height:1912},{width:1920,height:1080},{width,height}]) {
      const {visibleSource,screenRect:r} = fitClip(source,width/height,{width,height},"safe");
      assert.deepEqual(visibleSource,{x:0,y:0,...source});
      assert.ok(r.x>=width*.07-1 && r.y>=height*.07-1);
      assert.ok(Math.abs(width-2*r.x-r.width)<=1 && Math.abs(height-2*r.y-r.height)<=1);
      assert.ok(Math.abs(r.width/r.height-source.width/source.height)<.004);
    }
  }
  assert.equal(fitClip({width:880,height:1912},880/1912,{width:880,height:1912},"contain").screenRect.y,0);
});

test("handoff relocates referenced clips without leaking paths or overwriting projects",async () => {
  const dir=await mkdtemp(path.join(tmpdir(),"device-handoff-"));
  try {
    const source=path.join(dir,"source.mp4"), folder=path.join(dir,"editable");
    await writeFile(source,"fixture");
    const shot=id=>({id,durationSec:1,screenSegment:{path:source,fit:"safe"}});
    const scene={schemaVersion:"2.0",resolution:{width:1080,height:1920},fps:30,deviceId:"iphone-18-pro-max",shots:[shot("a"),shot("b")]};
    const result=await handoffScene(scene,folder);
    assert.equal(result.assets,1);
    assert.equal((await readdir(path.join(folder,"assets"))).length,1);
    const json=JSON.parse(await readFile(path.join(folder,"scene.json"),"utf8"));
    assert.match(json.shots[0].screenSegment.path,/^assets\/[a-f0-9]{64}\.mp4$/);
    assert.equal(json.shots[1].screenSegment.path,json.shots[0].screenSegment.path);
    assert.equal(scene.shots[0].screenSegment.path,source);
    const manifest=JSON.parse(await readFile(path.join(folder,"manifest.json"),"utf8"));
    for(const [f,h] of Object.entries(manifest.sha256))assert.equal(createHash("sha256").update(await readFile(path.join(folder,f))).digest("hex"),h);
    await assert.rejects(handoffScene(scene,folder),{code:"EEXIST"});
  } finally {await rm(dir,{recursive:true,force:true});}
});

test("projection checks UV extents before clipping and honors fold seams", async () => {
  const {croppedEdges} = await import("../dist/render/renderer.js");
  const matrix = [0.01,0,0.05,0,0.01,0,0,0,1];
  assert.deepEqual(croppedEdges(matrix,[0,1],0,100,100),["left"]);
  assert.deepEqual(croppedEdges(matrix,[0,1],0.07,100,100),[]);
  assert.deepEqual(croppedEdges(matrix,[0.5,1],0,100,100),[]);
  assert.deepEqual(croppedEdges([0.01,0,0,0,0.01,0,0.005,0,1],[0,1],0.07,100,100),["right","bottom"]);
  assert.deepEqual(croppedEdges(Array(9).fill(0),[0,1],0,100,100),["unprojectable"]);
});

test("compose insets new recordings, while existing scenes retain contain", async () => {
  const { composeSceneBlueprint, normalizeScene } = await import("../dist/index.js");
  const clip = { path: "demo.mp4", durationSec: 4 };
  const scene = composeSceneBlueprint({ theme: "apple_light", blueprint: "quick_3act", clip });
  const shots = scene.shots.filter(shot => shot.screenSegment);
  assert.ok(shots.length);
  for (const shot of shots) {
    assert.equal(shot.screenSegment.fit,"safe");
    assert.deepEqual(shot.screenSegment.padRgb,[255,255,255]);
    delete shot.screenSegment.fit;
    delete shot.screenSegment.padRgb;
  }
  const old = normalizeScene(scene).shots.flatMap(shot=>shot.devices).find(d=>d.screenSegment);
  assert.equal(old.screenSegment.fit,"contain");
});

test("bundled handoff rejects a modified tarball before npm runs", async () => {
  const { spawnSync } = await import("node:child_process");
  const dir = await mkdtemp(path.join(tmpdir(),"handoff-integrity-"));
  try {
    const folder = path.join(dir,"bundle"), tarball = path.join(dir,"package.tgz");
    await writeFile(tarball,"fixture");
    const scene={schemaVersion:"2.0",resolution:{width:1080,height:1920},fps:30,deviceId:"iphone-18-pro-max",shots:[{id:"main",durationSec:1}]};
    const {assets}=await handoffScene(scene,folder,tarball);
    assert.equal(assets,0);
    await writeFile(path.join(folder,"renderer.tgz"),"changed");
    const run=spawnSync(process.execPath,[path.join(folder,"setup.mjs")],{cwd:dir,encoding:"utf8"});
    assert.notEqual(run.status,0);
    assert.match(run.stderr,/File mismatch: renderer.tgz/);
    assert.ok(!(await readdir(folder)).some(f=>f.startsWith(".runtime-")));
  } finally {await rm(dir,{recursive:true,force:true});}
});
