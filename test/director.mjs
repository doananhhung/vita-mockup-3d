import assert from 'node:assert/strict';
import {readFileSync,statSync} from 'node:fs';
import {basename} from 'node:path';
import {critiqueScene,listDirectorTemplates,composeDirectorTemplate} from '../dist/index.js';

const templates = listDirectorTemplates();
assert.equal(new Set(templates.map(t=>t.id)).size,15);
assert.equal(listDirectorTemplates('bàn phím')[0].id,'rgb-keys');
assert.throws(()=>composeDirectorTemplate('unknown'));
for(const t of templates){
  assert.ok(statSync(t.preview).size>1000);
  assert.throws(()=>composeDirectorTemplate(t.id,{}));
  assert.throws(()=>composeDirectorTemplate(t.id,{demo:true,screens:['x']}));
  const example=JSON.parse(readFileSync('assets/director/'+t.id+'.json','utf8'));
  for(const eco of [false,true]){
    const scene=composeDirectorTemplate(t.id,{demo:true,eco});
    if(!eco) assert.deepEqual(JSON.parse(JSON.stringify(scene,(k,v)=>k==='path'?'assets/director/'+basename(v):v)),example);
    assert.equal(scene.shots.reduce((n,s)=>n+s.durationSec,0),t.durationSec);
    const result=await critiqueScene({scene});
    assert.ok(result.ok,t.id+JSON.stringify(result.issues));
    for(const shot of scene.shots){
      for(const d of shot.devices??[shot]){
        if(d.screenSegment) assert.ok(statSync(d.screenSegment.path).size);
        if(eco && d.motion) assert.equal(d.motion.floatAmplitude,0);
      }
    }
  }
}
console.log('15 storyboards and 15 eco variants passed');
