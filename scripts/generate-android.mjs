/** Generate original, texture-free Android mockups. All design dimensions are in mm. */
import { writeFileSync } from "node:fs";

const designs = [
  // id, finish, width, height, corner radius, bezel, display, linear RGB
  ["ultra", "Graphite", 79, 163, 5, 2, [1440, 3056], [.09,.11,.14]],
  ["bar", "Sage", 73, 153, 12, 2.3, [1080, 2340], [.34,.49,.42]],
  ["pixel-8", "Rose", 70.8, 150.5, 12, 2.85, [1080, 2400], [.77,.48,.42]],
  ["orbit", "Cobalt", 76, 161, 10, 2, [1440, 3140], [.045,.12,.29]],
];
for (const design of designs) generate(...design);

function generate(style, finish, width, height, radius, bezel, pixels, color) {
  const deviceId = 'android-' + style;
  const pixel = style === "pixel-8";
  const doc = {asset:{version:"2.0"}, scene:0, scenes:[{nodes:[]}], nodes:[], meshes:[],
    materials:[], accessors:[], bufferViews:[], buffers:[]};
  const chunks = [];
  let bytes = 0, triangles = 0;
  function material(name, rgb, metallicFactor, roughnessFactor) {
    return doc.materials.push({name, pbrMetallicRoughness:{
      baseColorFactor:[...rgb,1], metallicFactor, roughnessFactor}}) - 1;
  }
  const frame = material("Alloy", color.map(v=>v*.7+.12), .8,.27);
  const back = material(finish, color, .32,.36);
  const black = material("Ceramic", [.004,.005,.008], .85,.22);
  const glass = material("Optics", [.012,.025,.06], .83,.12);
  const coating = material("Coating", [.06,.11,.20], .76,.16);
  const light = material("Flash", [.96,.86,.64], .1,.34);
  const display = material("SCREEN_0_display", [.01,.01,.01], 0,.4);

  function attribute(data, size) {
    const array = Float32Array.from(data);
    const buf = Buffer.from(array.buffer);
    const bufferView = doc.bufferViews.push({buffer:0, byteOffset:bytes, byteLength:buf.length})-1;
    chunks.push(buf);
    bytes += buf.length;
    const axes = Array.from({length:size}, (_,i)=>array.filter((_,j)=>j%size===i));
    return doc.accessors.push({bufferView, componentType:5126, count:data.length/size,
      type:'VEC'+size, min:axes.map(a=>Math.min(...a)), max:axes.map(a=>Math.max(...a))})-1;
  }

  // Sweep a rounded rectangle through bevel rings, counterclockwise seen from +Z.
  function part(name, mat, x,y,z,w,h,r,depth=0,b=0) {
    const pos=[], uv=[];
    function ring(inset, dz) {
      const points=[];
      for(let q=0;q<4;q++) {
        const cx = (q===0 || q===3 ? 1:-1)*(w/2-r);
        const cy = (q<2 ? 1:-1)*(h/2-r);
        const n = r>8 ? 14:8;
        for(let j=0;j<=n;j++) {
          if(j===n && (q%2===0 ? w:h)===2*r) continue;
          const a=(q+j/n)*Math.PI/2;
          points.push([cx+(r-inset)*Math.cos(a),cy+(r-inset)*Math.sin(a),dz]);
        }
      }
      return points;
    }
    function tri(...vertices) {
      triangles++;
      for(const [u,v,d] of vertices) {
        pos.push((x+u)/1000,(y+v)/1000,(z+d)/1000);
        if(mat===display) uv.push(.5+u/w,.5-v/h);
      }
    }
    const t=depth/2;
    const rings=depth ? [ring(b,-t),ring(0,-t+b),ring(0,t-b),ring(b,t)] : [ring(0,0)];
    const top=rings.at(-1), bottom=rings[0];
    for(let i=0;i<top.length;i++) {
      const j=(i+1)%top.length;
      tri([0,0,t],top[i],top[j]);
      if(depth) tri([0,0,-t],bottom[j],bottom[i]);
      for(let k=1;k<rings.length;k++) {
        const a=rings[k-1], c=rings[k];
        tri(a[i],a[j],c[j]);
        tri(a[i],c[j],c[i]);
      }
    }
    const attributes={POSITION:attribute(pos,3)};
    if(uv.length) attributes.TEXCOORD_0=attribute(uv,2);
    const mesh=doc.meshes.push({primitives:[{attributes,material:mat}]})-1;
    doc.scenes[0].nodes.push(doc.nodes.push({name,mesh})-1);
  }
  function disc(name,mat,x,y,z,r,d) {
    part(name,mat,x,y,z,r*2,r*2,r,d,Math.min(.24,d*.32));
  }
  part("Rail",frame,0,0,0,width,height,radius,8,.65);
  part("Rear",back,0,0,-4,width-2,height-2,radius-1,.6,.18);
  part("Bezel",black,0,0,4,width-1.6,height-1.6,radius-.8,.6,.18);
  const sw=width-2*bezel, sh=height-2*bezel;
  part("SCREEN_0",display,0,0,4.34,sw,sh,radius-bezel);
  disc("Selfie",black,0,sh/2-4,4.39,1.7,.09);
  for(const [y,h] of [[26,21],[3,13]]) part("Button",frame,width/2,y,0,1.4,h,.65,3,.35);

  const cy=height/2-22;
  let lenses;
  if(pixel) {
    part("Bridge",frame,0,cy,-5.6,width,20,3,3,.65);
    part("Visor",black,10,cy,-7.1,39,16,8,.6,.18);
    lenses=[[20,cy,6.9],[0,cy,6.9]];
    disc("Flash",light,-20,cy,-7.2,3,.5);
    disc("Microphone",black,-14,cy,-7.2,.65,.4);
  } else if(style==="bar") {
    part("Bridge",frame,0,cy,-5.6,width-5,21,10,3,.6);
    part("Visor",black,6,cy,-7.1,48,16,8,.6,.18);
    lenses=[[19,cy,6],[5,cy,6],[-9,cy,5]];
    disc("Flash",light,-25,cy,-7.2,3,.5);
  } else if(style==="ultra") {
    lenses=[[25,cy+9,8],[25,cy-10,8],[25,cy-29,8],[8,cy+9,5],[8,cy-16,5]];
    disc("Flash",light,8,cy-3,-4.5,2.8,.6);
  } else {
    disc("Collar",frame,0,cy-12,-5.4,29,2.6);
    disc("Island",black,0,cy-12,-6.8,27.5,.7);
    lenses=[[11,cy-2,9],[-11,cy-2,9],[11,cy-23,9]];
    disc("Flash",light,-11,cy-23,-7.2,4,.6);
  }
  for(const [x,y,r] of lenses) {
    disc("Rim",frame,x,y,-6,r,3.8);
    disc("Lens",black,x,y,-7.95,r-.85,.45);
    disc("Coating",coating,x,y,-8.17,r*.56,.16);
    disc("Optic",glass,x,y,-8.25,r*.50,.12);
    disc("Aperture",black,x,y,-8.32,r*.26,.1);
    disc("Highlight",coating,x+r*.19,y+r*.19,-8.38,r*.095,.04);
  }
  doc.buffers.push({byteLength:bytes});
  const json=Buffer.from(JSON.stringify(doc));
  const padded=Buffer.alloc(Math.ceil(json.length/4)*4,32);
  json.copy(padded);
  const header=Buffer.alloc(20), bin=Buffer.alloc(8);
  header.write("glTF");
  header.writeUInt32LE(2,4);
  header.writeUInt32LE(28+padded.length+bytes,8);
  header.writeUInt32LE(padded.length,12);
  header.write("JSON",16);
  bin.writeUInt32LE(bytes);
  bin.write("BIN",4);
  const glb=Buffer.concat([header,padded,bin,...chunks]);
  const meta={deviceId,displayName:pixel ? 'Pixel 8 (Rose, unofficial)' : 'Android '+style[0].toUpperCase()+style.slice(1)+' ('+finish+')',
    version:"1.0.0",dimensionsMeters:{width:(width+.7)/1000,height:height/1000,depth:.012835},
    triangleCount:triangles,glbSizeBytes:glb.length,dracoCompressed:false,
    screens:[{id:0,nodeName:"SCREEN_0",materialName:"SCREEN_0_display",widthMeters:sw/1000,
      heightMeters:sh/1000,centreMeters:[0,0,.00434],aspectRatio:sw/sh,recommendedResolutionPx:pixels,cutoutNode:"Selfie"}]};
  const file=ext=>new URL('../assets/models/'+deviceId+ext,import.meta.url);
  writeFileSync(file('.glb'),glb);
  writeFileSync(file('.meta.json'),JSON.stringify(meta,null,2)+'\n');
}
