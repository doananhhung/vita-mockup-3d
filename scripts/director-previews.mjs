import { createCanvas, loadImage } from '@napi-rs/canvas';
import {mkdir,writeFile} from 'node:fs/promises';
import {listDirectorTemplates,composeDirectorTemplate,renderPreview} from '../dist/index.js';

const dir='assets/director';
await mkdir(dir,{recursive:true});
await mkdir('.cache',{recursive:true});
const entries=listDirectorTemplates();
const gallery=createCanvas(1440,5*347+136),g=gallery.getContext('2d');
g.fillStyle='#111622';g.fillRect(0,0,gallery.width,gallery.height);
g.fillStyle='#fbfaf6';g.font='bold 44px Arial';g.fillText('VITA     /     Director',38,65);
g.font='22px Arial';g.fillStyle='#91d7cb';g.fillText('15 STORIES      •      9:16      /      DREAM',1000,60);
const demos=[
 ['Forma','My space','Collections','Favorites','New ideas'],
 ['Nocturne','Blue hour','Lens  35 mm','Exposure','Studio'],
 ['Still','04:00','Breathe in','Pause','Breathe out'],
 ['Prism','Neon wave','Ocean','Violet','Sunrise'],
 ['Pocket','₫ 2.840.000','Shopping','Travel','Food'],
 ['Tint','Coastline','Original','Warm','Contrast'],
 ['Memo','Ideas','Design a cover','Sketch a logo','Pick a palette'],
 ['Digest','Field notes','Research','Outline','Key points'],
 ['Stride','5.24 km','Pace    5:28','Time    28:39','Route'],
 ['Tempo','25:00','Deep work','Break','Sessions'],
 ['Roam','Đà Lạt','Lakeside','Old town','Pine forest'],
 ['Hue','Aurora','Day','Night','Custom'],
 ['Lingo','bonjour','Hello','Listen','Practice'],
 ['Sage','Basil pasta','Fresh basil','Olive oil','Tomatoes'],
 ['Pulse','12,408','Visitors','Activity','Trends']
];
function demo(i,k){
 const [app,main,...rows]=demos[i], c=createCanvas(540,1170),p=c.getContext('2d');
 const hue=(i*43+k*76+212)%360;
 const dark=[1,3,7,8,9,11].includes(i),ink=dark?'#fff':'#141829',bg=dark?'#111325':'#f3f5f8',card=dark?'#20243c':'#fff';
 const rect=(x,y,w,h,r,color)=>{p.fillStyle=color;p.beginPath();p.roundRect(x,y,w,h,r);p.fill()};
 const label=(t,x,y,size,color=ink)=>{p.fillStyle=color;p.font='bold '+size+'px "Segoe UI", Arial';p.fillText(t,x,y)};
 const accent='hsl('+hue+',68%,48%)', grad=p.createLinearGradient(20,220,460,600);
 grad.addColorStop(0,'hsl('+hue+',72%,37%)');grad.addColorStop(1,'hsl('+((hue+60)%360)+',80%,65%)');
 rect(0,0,540,1170,0,bg);label('9:41',49,47,19);label('•••  5G',410,47,18);
 label(app,36,157,54);rect(434,101,65,65,33,grad);label('+',454,146,32,'white');
 rect(30,219,480,410,38,grad);label((k&&i===7?'Summary':main),60,304,44,'#fff');
 if([4,8,14].includes(i)){
  for(let j=0;j<11;j++){const h=62+100*Math.sin(j*2.3+i)**2+7*j;rect(60+j*39,590-h,25,h,11,'#ffffffbf')}
 }else if([2,9].includes(i)){
  for(let j=0;j<8;j++){p.beginPath();p.arc(270,455,45+j*10,0,Math.PI*2);p.strokeStyle='#ffffff99';p.lineWidth=4;p.stroke()}
 }else{
  rect(k?125:347,339,78,78,39,'#fff8bc');
  for(let j=0;j<3;j++){p.beginPath();p.moveTo(30,575);for(let x=30;x<=510;x++)p.lineTo(x,445+j*52+42*Math.cos(x/89+j+i+k));p.lineTo(510,588);p.lineTo(30,588);p.fillStyle=['#ffffff45','#ffffff64','#0c153c80'][j];p.fill()}
 }
 rows.forEach((t,j)=>{const y=676+j*114;rect(30,y,480,96,23,card);rect(54,y+23,50,50,16,j===1?grad:accent);label(t,128,y+60,27);label('›',456,y+59,29)});
 if(i===3){rect(0,650,540,435,0,bg);['QWERTYUIOP','ASDFGHJKL','ZXCVBNM'].forEach((s,j)=>[...s].forEach((v,z)=>{const x=12+(10-s.length)*26+z*52;rect(x,685+j*95,47,84,10,grad);label(v,x+11,737+j*95,24,'white')}));rect(110,981,320,62,16,grad)}
 rect(150,1132,240,8,4,ink);
 return c.toBuffer('image/png');
}
for(const [i,t] of entries.entries()){
 for(let j=0;j<t.inputs;j++)await writeFile(dir+'/'+t.id+'-'+j+'.png',demo(i,j));
 const scene=composeDirectorTemplate(t.id,{demo:true});
 const local=JSON.parse(JSON.stringify(scene,(key,val)=>key==='path'?dir+'/'+val.split(/[\\/]/).pop():val));
 await writeFile(dir+'/'+t.id+'.json',JSON.stringify(local,null,2)+'\n');
 const strip=createCanvas(270*scene.shots.length,480),ctx=strip.getContext('2d');
 let time=0;
 for(const [j,shot] of scene.shots.entries()){
  const outputPath='.cache/director-'+t.id+'-'+j+'.png';
  await renderPreview({scene,frameIndex:Math.round((time+shot.durationSec*.65)*scene.fps),outputPath,transparent:false,draft:true});
  ctx.drawImage(await loadImage(outputPath),270*j,0,270,480);time+=shot.durationSec;
 }
 await writeFile(t.preview,strip.toBuffer('image/jpeg',90));
 const x=36+i%3*466,y=100+Math.floor(i/3)*347;
 g.font='bold 23px Arial';g.fillStyle='#fff';g.fillText(String(i+1).padStart(2,'0')+'    '+t.id,x,y+23);
 g.font='18px Arial';g.fillStyle='#91d7cb';g.fillText(t.durationSec+'s / '+t.cost,x+310,y+23);
 for(const [j,k] of [0,1,scene.shots.length-1].entries())g.drawImage(strip,k*270,0,270,480,x+j*145,y+45,142,253);
 console.log(t.id);
}
await writeFile(dir+'/gallery.jpg',gallery.toBuffer('image/jpeg',92));
