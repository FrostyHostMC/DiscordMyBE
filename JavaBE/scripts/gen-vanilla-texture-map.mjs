import fs from 'fs'; import zlib from 'zlib'; import path from 'path'; import crypto from 'crypto'; import {execSync} from 'child_process';
const HOME=process.env.HOME;
// Inputs: BEDROCK_TEXTURES = <bedrock-samples>/resource_pack/textures, JAVA_JAR = a vanilla client .jar
const BED=process.env.BEDROCK_TEXTURES;
const JAR=process.env.JAVA_JAR;
if(!BED||!JAR){console.error('Set BEDROCK_TEXTURES and JAVA_JAR first.');process.exit(1);}
function decode(buf){ // returns {w,h,rgba} or null
  if(buf.readUInt32BE(0)!==0x89504e47) return null;
  let p=8,w,h,bd,ct,il,plte=null,trns=null;const idat=[];
  while(p<buf.length){const len=buf.readUInt32BE(p),t=buf.toString('ascii',p+4,p+8),d=buf.subarray(p+8,p+8+len);p+=12+len;
    if(t==='IHDR'){w=d.readUInt32BE(0);h=d.readUInt32BE(4);bd=d[8];ct=d[9];il=d[12];}
    else if(t==='PLTE')plte=d;else if(t==='tRNS')trns=d;else if(t==='IDAT')idat.push(d);else if(t==='IEND')break;}
  if(il||bd!==8&&!(ct===3&&bd<=8)) return null;
  const ch={0:1,2:3,3:1,4:2,6:4}[ct]; const bpp=ch; const stride=w*ch;
  const raw=zlib.inflateSync(Buffer.concat(idat)); const out=Buffer.alloc(h*stride);
  for(let y=0;y<h;y++){const f=raw[y*(stride+1)];const s=y*(stride+1)+1;
    for(let x=0;x<stride;x++){const a=x>=bpp?out[y*stride+x-bpp]:0,b=y?out[(y-1)*stride+x]:0,c=(x>=bpp&&y)?out[(y-1)*stride+x-bpp]:0;let v=raw[s+x];
      if(f===1)v+=a;else if(f===2)v+=b;else if(f===3)v+=(a+b)>>1;else if(f===4){const pp=a+b-c,pa=Math.abs(pp-a),pb=Math.abs(pp-b),pc=Math.abs(pp-c);v+=(pa<=pb&&pa<=pc)?a:(pb<=pc?b:c);}
      out[y*stride+x]=v&255;}}
  const rgba=Buffer.alloc(w*h*4);
  for(let i=0;i<w*h;i++){let r,g,b,a=255;
    if(ct===6){r=out[i*4];g=out[i*4+1];b=out[i*4+2];a=out[i*4+3];}
    else if(ct===2){r=out[i*3];g=out[i*3+1];b=out[i*3+2];}
    else if(ct===0){r=g=b=out[i];}
    else if(ct===4){r=g=b=out[i*2];a=out[i*2+1];}
    else {const k=out[i];r=plte[k*3];g=plte[k*3+1];b=plte[k*3+2];a=trns&&k<trns.length?trns[k]:255;}
    if(a===0){r=g=b=0;}
    rgba[i*4]=r;rgba[i*4+1]=g;rgba[i*4+2]=b;rgba[i*4+3]=a;}
  return {w,h,rgba};}

function decodeTga(buf){const idl=buf[0],ctype=buf[1],it=buf[2];const w=buf.readUInt16LE(12),h=buf.readUInt16LE(14),bpp=buf[16],desc=buf[17];
  if(![2,10].includes(it)||ctype!==0&&false)return null;if(bpp!==32&&bpp!==24)return null;const B=bpp/8;let p=18+idl;const px=Buffer.alloc(w*h*B);
  if(it===2){buf.copy(px,0,p,p+w*h*B);}else{let o=0;while(o<px.length){const hd=buf[p++];const c=(hd&127)+1;if(hd&128){for(let i=0;i<c;i++){buf.copy(px,o,p,p+B);o+=B;}p+=B;}else{buf.copy(px,o,p,p+c*B);o+=c*B;p+=c*B;}}}
  const rgba=Buffer.alloc(w*h*4);const top=!!(desc&32);
  for(let y=0;y<h;y++){const sy=top?y:h-1-y;for(let x=0;x<w;x++){const i=(sy*w+x)*B,o=(y*w+x)*4;const a=B===4?px[i+3]:255;if(a===0){continue;}rgba[o]=px[i+2];rgba[o+1]=px[i+1];rgba[o+2]=px[i];rgba[o+3]=a;}}
  return {w,h,rgba};}
const hash=(d)=>crypto.createHash('md5').update(d.rgba).update(`${d.w}x${d.h}`).digest('hex');
const walk=(d,base=d)=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(d+'/'+e.name,base):[path.relative(base,d+'/'+e.name).replace(/\\/g,'/')]);
// Bedrock
const bed={}; // kind -> name -> {hash,w,h}
for(const kind of ['blocks','items']){bed[kind]={};for(const f of walk(BED+'/'+kind).filter(f=>/\.(png|tga)$/.test(f)&&!/_mers\.|_normal\.|_heightmap\./.test(f))){const nm=f.slice(0,-4);if(bed[kind][nm]&&f.endsWith('.tga'))continue;const bf=fs.readFileSync(BED+'/'+kind+'/'+f);const d=f.endsWith('.tga')?decodeTga(bf):decode(bf);if(d)bed[kind][nm]={h:hash(d),w:d.w,ht:d.h,d};}}
// Java via python unzip to tmp
execSync(`rm -rf /tmp/vm/jt && mkdir -p /tmp/vm/jt && cd /tmp/vm/jt && python3 -c "import zipfile,os;z=zipfile.ZipFile('${JAR}');[z.extract(n,'.') for n in z.namelist() if n.startswith('assets/minecraft/textures/block/') or n.startswith('assets/minecraft/textures/item/')]"`);
const J='/tmp/vm/jt/assets/minecraft/textures';
const java={block:{},item:{}};
for(const kind of ['block','item'])for(const f of walk(J+'/'+kind).filter(f=>f.endsWith('.png'))){const d=decode(fs.readFileSync(J+'/'+kind+'/'+f));java[kind][f.slice(0,-4)]=d?{h:hash(d),w:d.w,ht:d.h,d}:null;}
// match
const map={block:{},item:{}},stat={};
for(const [jk,bk] of [['block','blocks'],['item','items']]){
  const byHash={};for(const [n,v] of Object.entries(bed[bk]))(byHash[v.h]??=[]).push(n);
  // also cross-kind (items using block textures) 
  let exact=0,pix=0,none=[];
  for(const [n,v] of Object.entries(java[jk])){
    if(!v){none.push(n);continue;}
    const cands=byHash[v.h]||[];
    let pick=null,how='';
    if(cands.length){ if(cands.includes(n)){pick=n;how='name+pixel';} else {const jt=new Set(n.split('_'));const sc=c=>c.split('_').filter(t=>jt.has(t)).length;pick=cands.slice().sort((a,b)=>sc(b)-sc(a)||a.length-b.length||a.localeCompare(b))[0];how='pixel';} }
    else if(bed[bk][n]){pick=n;how='name';}
    if(pick){map[jk][n]={b:pick,how}; if(how==='pixel')pix++; else exact++;} else none.push(n);}
  stat[jk]={java:Object.keys(java[jk]).length,matched:exact+pix,byName:exact,byPixelOnly:pix,unmatched:none.length};
  fs.writeFileSync(`/tmp/vm/unmatched_${jk}.txt`,none.join('\n'));
}

function frame(d){const s=Math.min(d.w,d.h);return {s,buf:d.rgba,w:d.w};}
function mad(a,b){const A=frame(a),B=frame(b);if(A.s!==B.s)return 1e9;const s=A.s;let sum=0,n=0;
  for(let y=0;y<s;y++)for(let x=0;x<s;x++){const i=(y*A.w+x)*4,j=(y*B.w+x)*4;const aa=A.buf[i+3],ba=B.buf[j+3];
    if(aa===0&&ba===0)continue;n++;if((aa===0)!==(ba===0)){sum+=255*3;continue;}
    sum+=Math.abs(A.buf[i]-B.buf[j])+Math.abs(A.buf[i+1]-B.buf[j+1])+Math.abs(A.buf[i+2]-B.buf[j+2]);}
  return n?sum/(n*3):1e9;}
const used=new Set();for(const k of ['block','item'])for(const v of Object.values(map[k]))used.add((k==='block'?'blocks/':'items/')+v.b);
let fuzzy={block:0,item:0};
for(const [jk,bkList] of [['block',['blocks']],['item',['items','blocks']]]){
  for(const [n,v] of Object.entries(java[jk])){ if(!v||map[jk][n])continue;
    let best=null,bs=1e9,second=1e9;
    for(const bk of bkList)for(const [bn,bv] of Object.entries(bed[bk])){ if(bv.w<8)continue; const m=mad(v.d,bv.d); if(m<bs){second=bs;bs=m;best=[bk,bn];}else if(m<second)second=m;}
    if(best&&bs<1.0&&(second-bs>=3||second>=1e8)&&best[1].split('_').some(t=>new Set(n.split('_')).has(t))){map[jk][n]={b:best[1],kind:best[0],how:'fuzzy'+bs.toFixed(1)};fuzzy[jk]++;}
  }}
// cross-kind pass for exact: items matching block textures by hash
for(const [n,v] of Object.entries(java.item)){ if(!v||map.item[n])continue; const c=Object.entries(bed.blocks).find(([bn,bv])=>bv.h===v.h); if(c)map.item[n]={b:c[0],kind:'blocks',how:'pixel'};}
stat.fuzzy=fuzzy;
// pass 3: same words in a different order (black_concrete = concrete_black); unique candidate only
const tok=n=>n.split('_').filter(Boolean).sort().join('_');
let tokHit={block:0,item:0};
for(const [jk,bkList] of [['block',['blocks']],['item',['items','blocks']]]){
  const idx={};for(const bk of bkList)for(const bn of Object.keys(bed[bk]))(idx[tok(bn)]??=[]).push([bk,bn]);
  for(const n of Object.keys(java[jk])){ if(map[jk][n])continue; const c=idx[tok(n)]; if(c&&c.length===1){map[jk][n]={b:c[0][1],kind:c[0][0],how:'words'};tokHit[jk]++;} }
}
stat.words=tokHit;
// pass 4: drop shape words / opaque variants and compare words, ranked by pixel distance among candidates sharing the most words
let tokFuzz={block:0,item:0};
for(const [jk,bkList] of [['block',['blocks']],['item',['items','blocks']]]){
  for(const [n,v] of Object.entries(java[jk])){ if(!v||map[jk][n])continue;
    const jt=new Set(n.split('_')); let best=null,bs=1e9,second=1e9;
    for(const bk of bkList)for(const [bn,bv] of Object.entries(bed[bk])){ const bt=bn.split('_'); const shared=bt.filter(t=>jt.has(t)).length; if(shared<Math.max(1,Math.min(jt.size,bt.length)-1)) continue; const m=mad(v.d,bv.d); if(m<bs){second=bs;bs=m;best=[bk,bn];}else if(m<second)second=m;}
    const bt2=best?best[1].split('/').pop().split('_'):[];const sub=best&&(bt2.every(t=>jt.has(t))||[...jt].every(t=>bt2.includes(t)));if(best&&sub&&bs<=14&&(second-bs>=4||second>=1e8)){map[jk][n]={b:best[1],kind:best[0],how:'words+pixel'+bs.toFixed(0)};tokFuzz[jk]++;}
  }}
stat.wordsPixel=tokFuzz;

for(const jk of ['block','item']){const un=Object.keys(java[jk]).filter(n=>!map[jk][n]);fs.writeFileSync(`/tmp/vm/unmatched_${jk}.txt`,un.join('\n'));stat[jk+'_unmatched_final']=un.length;}

fs.writeFileSync('/tmp/vm/map.json',JSON.stringify(map));console.log(JSON.stringify(stat));
