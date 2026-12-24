/** Render the two rigid housings and the flexible OLED from the open Duo mesh. */
import {NodeIO} from '@gltf-transform/core';
import {ALL_EXTENSIONS} from '@gltf-transform/extensions';
import {readFile, mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
import {createRequire} from 'node:module';
import {openVideoEncodePipe} from '../dist/media.js';

const [inner, cover, output='duo.mp4', count='120', size='960', direction='cycle'] = process.argv.slice(2);
const frames=Number(count), width=Number(size), height=Math.round(width/3)*2;
if (!inner || !cover || !Number.isInteger(frames) || frames<2 || frames>1800 ||
    !Number.isInteger(width) || width%2 || width<240 || width>2160 ||
    !['cycle','open','close'].includes(direction)) {
  throw Error('Usage: node scripts/duo.mjs inner.png cover.png [out.mp4] [frames] [width] [cycle|open|close]');
}
const wasm=createRequire(import.meta.url)('../pkg/vita_mockup_wasm.js');
const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc=await io.read(fileURLToPath(new URL('../assets/models/iphone-duo.glb',import.meta.url)));
const hdr=await readFile(new URL('../assets/env/studio.hdr',import.meta.url));
const nodes=new Map(doc.getRoot().listNodes().map(n=>[n.getName(),n]));
const inside=nodes.get('SCREEN_0').setName('Flexible OLED');
const outside=nodes.get('Out Display').getMesh().listPrimitives().find(p=>p.getMaterial().getName()==='OLED');

// A bent display cannot use a single planar homography. Keep UVs attached
// to the physical surface and let the rasterizer resolve self-occlusion.
function display(p, file, flip, w, h) {
  const png=execFileSync('ffmpeg',['-v','error','-i',file,'-frames:v','1','-vf',
    'scale='+w+':'+h+':flags=lanczos,format=rgb24','-c:v','png','-f','image2pipe','pipe:1'],{maxBuffer:16<<20});
  const texture=doc.createTexture().setImage(png).setMimeType('image/png');
  p.setMaterial(doc.createMaterial('OLED').setBaseColorFactor([0,0,0,1])
    .setEmissiveFactor([.85,.85,.85]).setEmissiveTexture(texture).setDoubleSided(true));
  p.setAttribute('COLOR_0',null).setAttribute('COLOR_1',null);
  const pos=p.getAttribute('POSITION'), lo=pos.getMin([]), hi=pos.getMax([]);
  const uv=new Float32Array(pos.getCount()*2);
  for(let i=0;i<pos.getCount();i++){
    const [x,y]=pos.getElement(i,[]);
    const u=(x-lo[0])/(hi[0]-lo[0]);
    uv[i*2]=flip?1-u:u;
    uv[i*2+1]=(hi[1]-y)/(hi[1]-lo[1]);
  }
  p.setAttribute('TEXCOORD_0',doc.createAccessor().setType('VEC2').setArray(uv).setBuffer(doc.getRoot().listBuffers()[0]));
}
display(inside.getMesh().listPrimitives()[0],inner,false,1024,722);
display(outside,cover,false,540,804);
const flexible=[inside,nodes.get('Surround')].flatMap(n=>n.getMesh().listPrimitives()).map(p=>{
  const pos=p.getAttribute('POSITION'),normal=p.getAttribute('NORMAL');
  return {pos,normal,xyz:pos.getArray().slice(),normals:normal.getArray().slice()};
});
const panels=['Frame L','Frame R'].map(name=>{
  const node=nodes.get(name);
  return {node,origin:[...node.getTranslation()]};
});
function fold(t){
  // In metres. Allow clearance for the raised rubber rim at full closure.
  const angle=t*Math.PI/2, pivot=.006, bendWidth=.003;
  const c=Math.cos(angle), s=Math.sin(angle);
  for(const {node,origin:[x,y,z]} of panels){
    const side=Math.sign(x), theta=-side*angle;
    node.setRotation([0,Math.cos(theta/2),0,-Math.sin(theta/2)])
      .setTranslation([x*c-side*(z-pivot)*s,y,pivot+Math.abs(x)*s+(z-pivot)*c]);
  }
  for(const {pos,normal,xyz,normals} of flexible){
    for(let i=0;i<pos.getCount();i++){
      const j=i*3,x=xyz[j],z=xyz[j+2],side=Math.sign(x);
      // Round the crease with a circular fillet tangent to both panels.
      const d=Math.abs(x), edge=bendWidth*s, r=bendWidth*c+pivot-z;
      const a=d<edge?angle*d/edge:angle;
      const ca=Math.cos(a),sa=Math.sin(a);
      const xx=d<edge ? r*sa : d*c+(pivot-z)*s;
      const zz=d<edge ? pivot+edge*s+(z-pivot)*c+r*(c-ca) : pivot+d*s+(z-pivot)*c;
      pos.setElement(i,[side*xx,xyz[j+1],zz]);
      normal.setElement(i,[normals[j]*ca-side*normals[j+2]*sa,normals[j+1],side*normals[j]*sa+normals[j+2]*ca]);
    }
  }
  nodes.get('Hinge').setTranslation([0,0,.0001+.0059*s*s*s*s]);
  nodes.get('Centered').setTranslation([0,0,-.041*s]);
}
const setup=JSON.stringify({width,height,msaaSamples:4,tileSize:32,exposure:1,toneMapping:'aces',
  materialMode:'realistic',shadowMode:'floating',shadowOpacity:.33,envIntensity:1,envRotationDeg:0,spotIntensity:.22});
const params=JSON.stringify({anisoMaxTaps:8,glassReflectionIntensity:.04,
  background:{type:'linear_gradient',top_rgb:[238,241,252],bottom_rgb:[162,177,210]},rgbaOutput:false});
await mkdir(dirname(output),{recursive:true});
const encoder=openVideoEncodePipe({outputPath:output,width,height,fps:24,crf:16,preset:'veryfast'});
try {
  for(let i=0;i<frames;i++){
    const u=i/(frames-1), phase=direction==='cycle'?1-Math.abs(2*u-1):direction==='open'?1-u:u;
    const t=(1-Math.cos(Math.PI*phase))/2;
    fold(t);
    const pose={devicePosition:[0,0,0],deviceRotationDeg:[-8,10+70*t*t+(direction==="cycle"?7*Math.sin(2*Math.PI*u)*(1-t):0),0],deviceScale:1,
      cameraPosition:[0,0,.288],cameraTarget:[0,0,0],cameraFovDeg:34,shadowOffsetY:-.071,shadowScale:1-.38*t};
    const session=new wasm.MockupSession(await io.writeBinary(doc),hdr);
    let frame;
    try{
      frame=session.render_pass1_frame(setup,JSON.stringify(pose));
      const rgb=wasm.composite_pass2_frame(frame.meta_json,frame.body_rgba(),frame.screen_alpha(),frame.glass_spec(),undefined,0,0,params);
      await encoder.writeFrame(rgb);
    }finally{frame?.free();session.free()}
  }
}finally{await encoder.finish()}
