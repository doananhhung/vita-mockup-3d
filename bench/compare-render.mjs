import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const [root, kind, cacheDir, outputPath, inputs] = process.argv.slice(2);
const {renderVideo} = await import(pathToFileURL(resolve(root,'dist/index.js')));
const moving = ['rotate','swap'].includes(kind);
const r = await renderVideo({cacheDir,outputPath,overwrite:true,runtime:{workerCount:2},scene:{
  deviceId:'galaxy-s26-ultra',durationSec:1,fps:24,resolution:{width:540,height:960},
  motion:{archetype:'gentle_float',yawStartDeg:15,yawEndDeg:moving?145:15,floatAmplitude:0},
  screenClip:{path:resolve(inputs,['swap','video'].includes(kind)?'motion.mp4':'still.png'),keepAudio:false}
}});
if(r.totalFrames!==24 || (kind==='swap'?r.pass1RenderedFrames!==0:r.pass1RenderedFrames===0)) throw Error(JSON.stringify(r));
