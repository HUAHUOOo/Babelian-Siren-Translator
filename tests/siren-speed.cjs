/* Exact-kernel regressions using public sprites and generated data only. */
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),F=require('./siren-fixture.cjs'),PNG=require('./png.cjs');
const source=fs.readFileSync(require.resolve('../src/siren-recognition.js'),'utf8');
const extract=(a,b)=>{const i=source.indexOf(a),j=source.indexOf(b,i);assert(i>=0&&j>i);return source.slice(i,j);};
const context={Math,Number,Object,Map,Float32Array,Uint32Array,rad:a=>a*Math.PI/180};
const kernel=vm.runInNewContext(extract(' function sample(',' function scaled(')+extract(' function asset(',' function support(')+extract(' function seedSupport(',' function insertTop(')+';({asset,placedMask,seedSupport,baseSeedSupport})',context);
function sample(bitmap,x,y){const {width:w,height:h,ink:a}=bitmap;if(x<0||y<0||x>w-1||y>h-1)return 0;const ix=x|0,iy=y|0,dx=x-ix,dy=y-iy,j=iy*w+ix,xx=ix<w-1?1:0,yy=iy<h-1?w:0;return a[j]*(1-dx)*(1-dy)+a[j+xx]*dx*(1-dy)+a[j+yy]*(1-dx)*dy+a[j+xx+yy]*dx*dy;}
function referenceMask(template,fit,bitmap){
 const w=bitmap.width,h=bitmap.height,ink=new Float32Array(w*h),c=Math.cos(fit.rotation*Math.PI/180),s=Math.sin(fit.rotation*Math.PI/180),scale=template.width/fit.size,reach=fit.size*.8;
 for(let y=Math.max(0,Math.floor(fit.cy-reach));y<=Math.min(h-1,Math.ceil(fit.cy+reach));y++)for(let x=Math.max(0,Math.floor(fit.cx-reach));x<=Math.min(w-1,Math.ceil(fit.cx+reach));x++){const dx=x-fit.cx,dy=y-fit.cy;ink[y*w+x]=sample(template,(dx*c+dy*s)*scale+template.width*template.pivotX,(-dx*s+dy*c)*scale+template.height*template.pivotY);}return ink;
}
function referenceScore(bitmap,pts,fit,base,negativePts=null){
 const c=Math.cos(fit.rotation*Math.PI/180)*fit.size,s=Math.sin(fit.rotation*Math.PI/180)*fit.size,w=bitmap.width,h=bitmap.height,a=bitmap.ink,b=base?.ink;let sum=0,unique=0,un=0,visible=0;
 for(let i=0;i<pts.length;i+=2){const x=Math.round(fit.cx+pts[i]*c-pts[i+1]*s),y=Math.round(fit.cy+pts[i]*s+pts[i+1]*c);if(x<0||x>=w||y<0||y>=h)continue;const j=y*w+x,v=a[j];visible++;sum+=v;if(!b||b[j]<.25){unique+=v;un++;}}
 const count=pts.length/2,full=sum/count,uniqueFraction=un/count,uniqueScore=un?unique/un:0;let score=base?(full*.25+uniqueScore*.75)*Math.min(1,uniqueFraction/.40):full,negativeInk=0;
 if(negativePts?.length&&full>.5){for(let i=0;i<negativePts.length;i+=2){const x=Math.round(fit.cx+negativePts[i]*c-negativePts[i+1]*s),y=Math.round(fit.cy+negativePts[i]*s+negativePts[i+1]*c);if(x>=0&&x<w&&y>=0&&y<h)negativeInk+=a[y*w+x];}negativeInk/=negativePts.length/2;score-=Math.max(0,negativeInk-.38)*.85;}
 return {score,support:full,uniqueSupport:uniqueScore,uniqueFraction,visible:visible/count,negativeInk};
}
function referencePoints(t,limit,negative){
 const ids=[];let left=t.width,right=0,top=t.height,bottom=0;for(let y=0;y<t.height;y++)for(let x=0;x<t.width;x++)if(t.ink[y*t.width+x]>.7){ids.push(y*t.width+x);left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}
 const indices=negative?[]:ids;if(negative)for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++)if(t.ink[y*t.width+x]<.1)indices.push(y*t.width+x);
 const n=Math.min(limit,indices.length),p=new Float32Array(n*2);for(let i=0;i<n;i++){const q=indices[Math.floor((i+.5)*indices.length/n)];p[i*2]=(q%t.width)/t.width-t.pivotX;p[i*2+1]=Math.floor(q/t.width)/t.width-t.height/t.width*t.pivotY;}return p;
}
const equal=(a,b)=>assert.deepEqual(Buffer.from(a.buffer),Buffer.from(b.buffer));
const hot=vm.runInNewContext(extract(' function probeFits(',' function rasterBenefit(')+';({fastLetterSeed,fastBaseSeed,supportLetterBound,supportBaseBound})',context);
function probeData(pts){
 const count=pts.length/2,px=new Float32Array(count),py=new Float32Array(count);let maxR=0;
 for(let i=0;i<count;i++){px[i]=pts[2*i];py[i]=pts[2*i+1];maxR=Math.max(maxR,Math.hypot(px[i],py[i]));}
 return {pts,px,py,count,maxR};
}
function checkBound(actual,expected,floor){
 if(actual===null)assert(expected.score<floor,'Only a losing score may be bounded away');
 else assert.equal(JSON.stringify(actual),JSON.stringify(expected));
}
let state=124784,maskChecks=0,accepted=0;const random=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/2**32);
for(const a of [F.assets.base,...Object.values(F.assets.letters)]){
 const t=kernel.asset({...a,...PNG(Buffer.from(a.src.split(',')[1],'base64'))},true);
 for(const n of [16,32,64,96,150,180,240,420,480,1000]){equal(t.points(n),referencePoints(t,n,false));equal(t.negativePoints(n),referencePoints(t,n,true));assert.equal(t.points(n),t.points(n));}
 for(const [ordered,probe] of [[t.points,t.probePoints],[t.negativePoints,t.probeNegativePoints]]){
  const pairs=p=>Array.from({length:p.length/2},(_,i)=>p[2*i]+','+p[2*i+1]);
  for(const n of [1,16,64,96,180,420]){
   const row=ordered(n),spread=probe(n);
   const soa=probe===t.probePoints?t.probeData:t.probeNegativeData,data=soa(n),ref=probeData(spread);
   assert.strictEqual(data,soa(n));assert.strictEqual(data.pts,spread);assert.equal(data.maxR,ref.maxR);
   assert.equal(data.count,ref.count);equal(data.px,ref.px);equal(data.py,ref.py);
   assert.strictEqual(spread,probe(n));assert.deepEqual(pairs(spread).sort(),pairs(row).sort());
   if(row.length>=64){
    const y=i=>spread[2*i+1],prefix=Array.from({length:16},(_,i)=>y(i));
    assert(Math.max(...prefix)-Math.min(...prefix)>=(row.at(-1)-row[1])*.65,'Probe prefix spans the glyph');
   }
  }
 }
 for(let i=0;i<55;i++){const p={cx:-40+random()*210,cy:-40+random()*210,size:4+random()*290,rotation:i<12?i*90+1e-10:random()*720-360};equal(kernel.placedMask(t,p,{width:128,height:128}).ink,referenceMask(t,p,{width:128,height:128}));maskChecks++;}
 for(const rotation of [NaN,Infinity]){const p={cx:40,cy:40,size:50,rotation};equal(kernel.placedMask(t,p,{width:80,height:80}).ink,referenceMask(t,p,{width:80,height:80}));}
}
for(const pivot of [-.2,0,.5,1,1.3]){const data=new Uint8Array(64*48*4);for(let y=2;y<8;y++)for(let x=3;x<10;x++)data[(y*64+x)*4+3]=x%2?255:1;const t=kernel.asset({width:64,height:48,pivotX:pivot,pivotY:1-pivot,data});for(let k=0;k<50;k++){const p={cx:random()*100,cy:random()*100,size:10+random()*180,rotation:random()*360};equal(kernel.placedMask(t,p,{width:100,height:100}).ink,referenceMask(t,p,{width:100,height:100}));maskChecks++;}}
// Workers receive byte views. Check every byte, a nonzero offset, and
// isolation of the converted snapshot. Normalized masks remain borrowed.
{
 const asset=vm.runInNewContext(extract(' function asset(',' function rasterBounds(')+';asset',{Uint8Array,Float32Array,Uint32Array});
 const bytes=new Uint8Array(263).subarray(3,259);
 for(let i=0;i<bytes.length;i++)bytes[i]=i;
 const input={width:16,height:16,alpha:bytes},expected=Float32Array.from(bytes,v=>v/255);
 const mask=asset(input);
 assert.deepEqual(mask.ink,expected);assert(mask.inkBox);
 bytes.fill(1);assert.deepEqual(mask.ink,expected);
 assert.strictEqual(asset(input).ink,bytes);
 bytes.fill(255,16);
 bytes[Symbol.iterator]=function*(){for(let i=this.length-1;i>=0;i--)yield this[i];};
 assert.deepEqual(asset(input).ink,Float32Array.from(bytes,v=>v/255));
}
const alpha=new Float32Array(32*32);alpha.fill(1,32*12,32*14);const borrowed=kernel.asset({width:32,height:32,alpha});assert(!borrowed.inkBox);alpha[0]=1;const p={cx:40,cy:40,size:60,rotation:30};equal(kernel.placedMask(borrowed,p,{width:80,height:80}).ink,referenceMask(borrowed,p,{width:80,height:80}));
for(let k=0;k<10000;k++){
 const width=48,height=48,count=1+k%96,ink=Float32Array.from({length:width*height},()=>k%4===0?1:k%4===1?.9:random()),base={ink:Float32Array.from({length:ink.length},()=>random()<.35?1:0)},bitmap={width,height,ink},pts=Float32Array.from({length:count*2},()=>random()-.5),p={cx:random()*48,cy:random()*48,size:8+random()*64,rotation:random()*360-180},minimum=k%5===0?.69:.69+random()*.3,basis={c:Math.cos(p.rotation*Math.PI/180),s:Math.sin(p.rotation*Math.PI/180)};
 const full=referenceScore(bitmap,pts,p,base),fast=kernel.seedSupport(bitmap,pts,p.cx,p.cy,p.size,base,basis,minimum),passes=full.score>minimum&&full.uniqueFraction>.35&&full.visible>.95;assert.equal(!!fast,passes);if(fast){assert.equal(JSON.stringify(fast),JSON.stringify(full));accepted++;}
 const probe=probeData(pts),flags=Uint8Array.from(base.ink,v=>v<.25?1:0),c=basis.c*p.size,s=basis.s*p.size;
 const seed=hot.fastLetterSeed(bitmap,probe,p.cx,p.cy,c,s,flags,minimum);
 assert.equal(JSON.stringify(seed),JSON.stringify(fast));
 const floor=k%3?minimum:full.score;
 checkBound(hot.supportLetterBound(bitmap,probe,p.cx,p.cy,c,s,p.size,flags,floor),full,floor);
}
assert(accepted>100);
for(let k=0;k<10000;k++){
 const width=48,height=48,ink=Float32Array.from({length:width*height},()=>k%4===0?1:k%4===1?.8:random()),bitmap={width,height,ink},pts=Float32Array.from({length:(1+k%128)*2},()=>random()-.5),negative=k%3?Float32Array.from({length:128},()=>random()-.5):null,p={cx:random()*48,cy:random()*48,size:8+random()*70,rotation:random()*360},minimum=k%5===0?.52:.52+random()*.47;
 const full=referenceScore(bitmap,pts,p,null,negative),fast=kernel.baseSeedSupport(bitmap,pts,negative,p.cx,p.cy,Math.cos(p.rotation*Math.PI/180)*p.size,Math.sin(p.rotation*Math.PI/180)*p.size,minimum);assert.equal(!!fast,full.score>minimum&&full.visible>.92);if(fast)assert.equal(JSON.stringify(fast),JSON.stringify(full));
 const probe=probeData(pts),neg=negative&&probeData(negative),c=Math.cos(p.rotation*Math.PI/180)*p.size,s=Math.sin(p.rotation*Math.PI/180)*p.size;
 assert.equal(JSON.stringify(hot.fastBaseSeed(bitmap,probe,neg,p.cx,p.cy,c,s,p.size,minimum)),JSON.stringify(fast));
 const floor=k%3?minimum:full.score;
 checkBound(hot.supportBaseBound(bitmap,probe,neg,p.cx,p.cy,c,s,p.size,floor),full,floor);
}
const E=require('../src/siren-recognition.js'),decode=a=>({...a,...PNG(Buffer.from(a.src.split(',')[1],'base64'))}),templates={base:decode(F.assets.base),letters:Object.fromEntries(Object.entries(F.assets.letters).map(([id,a])=>[id,decode(a)])),path:F.path},engine=E.create(templates),base=engine.binarize(templates.base);
// Exact half-pixel ties at both edges, a partial final chunk, and negative
// probes that can clip even when all positive samples fit.
const ties=probeData(Float32Array.from({length:50},(_,i)=>((i%7)-3)/16));
const wide=probeData(Float32Array.from(ties.pts,v=>v*5));
const tile={width:32,height:32,ink:Float32Array.from({length:1024},(_,i)=>i%3?.875:.625)};
const cover={ink:Float32Array.from(tile.ink,(_,i)=>i%3?.249:.25)},flags=Uint8Array.from(cover.ink,v=>v<.25?1:0);
for(const cx of [-.5,.5,7.5,15.5,30.5,31.5]){
 const pose={cx,cy:15.5,size:16,rotation:0},letter=referenceScore(tile,ties.pts,pose,cover),spiral=referenceScore(tile,ties.pts,pose,null,wide.pts);
 checkBound(hot.supportLetterBound(tile,ties,cx,15.5,16,0,16,flags,letter.score),letter,letter.score);
 checkBound(hot.supportBaseBound(tile,ties,wide,cx,15.5,16,0,16,spiral.score),spiral,spiral.score);
}
assert.deepEqual(engine.detectGroups(base,{coarseSide:96,noSplit:true}),engine.detectGroups(base,{coarseSide:96,noSplit:true,coarsePruning:false}),'Complete base outputs must match exhaustive scoring');
// Compare the full six-glyph fit, including rival scores, ordering and diagnostics.
const C=require('../src/siren-core.js'),fixture=fs.readFileSync(require.resolve('./siren-recognition.cjs'),'utf8');
const synthetic=new Function('C','F','templates',fixture.slice(fixture.indexOf('function sample(bitmap'),fixture.indexOf('function reading(result)'))+';return synthetic;')(C,F,templates);
const crowded=synthetic('ABCDEF'),hint={cx:300,cy:300,size:500,rotation:0},settings={fitSide:320,letterCoarseSide:160};
const fit=engine.fitGroup(crowded,hint,{...settings,coarsePruning:true});
assert(fit.items.length);assert.deepEqual(fit,engine.fitGroup(crowded,hint,{...settings,coarsePruning:false}));
// Instrument only the private kernels to check fallback and floor propagation.
const observer={bounded:0,rejected:0,floors:[],wrap(fn){return (...args)=>{
 const floor=args.at(-1);this.floors.push(floor);if(Number.isFinite(floor))this.bounded++;
 const result=fn(...args);if(result===null)this.rejected++;return result;
};}};
const instrumented=source.replace('return {binarize,detectGroups,fitGroup,measurePlacement,deepRegion,reconstruct}',
 'supportLetterBound=observer.wrap(supportLetterBound);supportBaseBound=observer.wrap(supportBaseBound);return {baseTemplate,letters,refine}');
const harness=new Function('module','observer',instrumented+';return module.exports;')({exports:{}},observer).create(templates);
// At a single centre, (-4 size,+4 angle) and (+4 size,-4 angle) tie.
// Angle-first evaluation visits the second pose first. Size-first precedence
// must still win, even with the final floor exactly equal to the winning score.
const onePoint=probeData(Float32Array.of(.45,.30)),toy={probeData:()=>onePoint};
const tieBitmap={width:64,height:64,ink:new Float32Array(4096)},tieStart={cx:30,cy:30,size:32,rotation:0};
tieBitmap.ink[39*64+42]=tieBitmap.ink[40*64+47]=1;
for(const coarsePruning of [true,false]){
 const winner=harness.refine(tieBitmap,toy,tieStart,null,{coarsePruning,steps:[4],lastStepFloor:1,containsCenter:p=>p.cx===30&&p.cy===30});
 assert.deepEqual([winner.size,winner.rotation,winner.score],[28,4,1]);
}
// A perfect letter cannot be improved on bounded ink. Do not stop at the
// first perfect angle: a smaller size at this same centre wins the tie.
{
 const mask={ink:new Float32Array(64*64)};
 const opts={steps:[4],lastStepFloor:1,containsCenter:p=>p.cx===30&&p.cy===30};
 const fit=(bitmap,pose,coarsePruning)=>harness.refine(bitmap,toy,pose,mask,{...opts,coarsePruning});
 const winner=fit(tieBitmap,tieStart,true);
 assert.deepEqual(winner,fit(tieBitmap,tieStart,false));
 assert.deepEqual([winner.size,winner.rotation,winner.score],[28,4,1]);
 const before=observer.bounded;
 assert.deepEqual(fit(tieBitmap,winner,true),winner);
 assert.equal(observer.bounded,before,'A perfect incumbent needs no neighbour scores');
 const unusual={...tieBitmap,ink:tieBitmap.ink.slice()};
 unusual.ink[40*64+44]=1;unusual.ink[39*64+42]=1.125;
 const better=fit(unusual,tieStart,true);
 assert.deepEqual(better,fit(unusual,tieStart,false));assert.equal(better.score,1.125);
}
// Compare exact interior half ties and the clipped predecessor of .5.
// Alternate independent and covered grayscale pixels so a one-pixel shift shows.
{
 const point=probeData(Float32Array.of(0,0));
 for(const cx of [.49999999999999994,.5,1.4999999999999998,1.5,7.499999999999999,7.5,30.5,31.5]){
  const pose={cx,cy:15.5,size:16,rotation:0},expected=referenceScore(tile,point.pts,pose,cover);
  const got=hot.supportLetterBound(tile,point,cx,pose.cy,16,0,16,flags,expected.score);
  assert.deepEqual({...got},expected);
 }
}
for(const invalid of [null,NaN,Infinity,-.25,1.5]){
 const width=52,height=48,ink=Float32Array.from({length:width*height},()=>random()),bitmap={width,height,ink};
 if(invalid!==null)ink[width*24+26]=invalid;
 // Off-image samples and heavy base coverage must still be scored in refine.
 const mask={ink:Float32Array.from(ink,()=>random()<.8?1:0)},before=observer.bounded;
 for(const isBase of [true,false])for(const cx of [3,26,48]){
  const template=isBase?harness.baseTemplate:harness.letters.A,baseMask=isBase?null:mask;
  const pose={cx,cy:24,size:36,rotation:19,delta:6};
  const options={samples:180,steps:[3,1,.5],background:isBase,bearingBase:isBase?null:{cx:15,cy:13},containsCenter:p=>p.cx>=2};
  const full=harness.refine(bitmap,template,pose,baseMask,{...options,coarsePruning:false});
  const fast=harness.refine(bitmap,template,pose,baseMask,{...options,coarsePruning:true});
  assert.deepEqual(fast,full);
  if(invalid===null){
   for(const floor of [full.score-1e-9,full.score,full.score+.2]){
    const pruned=harness.refine(bitmap,template,pose,baseMask,{...options,lastStepFloor:floor});
    if(full.score>=floor)assert.deepEqual(pruned,full);
    else assert(pruned.score<=floor);
   }
   observer.floors=[];
   harness.refine(bitmap,template,pose,baseMask,{...options,lastStepFloor:2});
   const first=observer.floors.indexOf(2);
   assert(first>0&&observer.floors.slice(first).every(value=>value===2),'Use the proposal floor only on the final step');
  }
  const expected=referenceScore(bitmap,template.probePoints(180),fast,baseMask,isBase?template.probeNegativePoints(96):null);
  for(const field of Object.keys(expected))assert.deepEqual(fast[field],expected[field]);
 }
 if(invalid===null)assert(observer.bounded>before&&observer.rejected>0,'Score bound rejected losing neighbours');
 else assert.equal(observer.bounded,before,'Invalid ink must disable all incumbent bounds');
}
// The packed coarse ceiling may discard losers only. Exercise both field
// limits, partial independent coverage, and strict equality at the floor.
{
 const {seedCeilings,fastLetterSeed}=vm.runInNewContext(extract(' function probeFits(',' function rasterBenefit(')+';({seedCeilings,fastLetterSeed})',context);
 const width=64,height=32,ink=new Float32Array(width*height),bitmap={width,height,ink};
 const mask={ink:new Float32Array(ink.length)},flags=new Uint8Array(ink.length);
 const pose={cx:31.5,cy:15.5,size:32,rotation:0};
 for(const count of [64,96]){
  const probe=probeData(Float32Array.from({length:count*2},(_,i)=>((i%2?Math.floor(i/32)-3:(i>>1)%16-8)/32)));
  for(const free of [0,Math.floor(.35*count),Math.ceil(.35*count),Math.ceil(.4*count),count])for(const v of [0,.6899999,.6900001,1]){
   for(let i=0;i<count;i++){
    const j=(13+Math.floor(i/16))*width+24+i%16;
    ink[j]=v;flags[j]=i<free?1:0;mask.ink[j]=i<free?.249:.25;
   }
   const upper=seedCeilings(bitmap,flags),full=referenceScore(bitmap,probe.pts,pose,mask);
   assert(upper);
   for(const floor of [.69,full.score,full.score-1e-10]){
    const actual=fastLetterSeed(bitmap,probe,31.5,15.5,32,0,flags,floor,32,upper);
    const expected=full.score>floor&&full.uniqueFraction>.35?full:null;
    assert.equal(JSON.stringify(actual),JSON.stringify(expected));
   }
  }
  // A weak prefix can still win on independent ink in the last 3/8.
  for(let i=0;i<count;i++){
   const j=(13+Math.floor(i/16))*width+24+i%16;
   ink[j]=i<count*5/8?i/256:1;flags[j]=i<count*5/8?0:1;mask.ink[j]=1-flags[j];
  }
  const late=referenceScore(bitmap,probe.pts,pose,mask);
  assert(late.score>.69);
  assert.equal(JSON.stringify(fastLetterSeed(bitmap,probe,31.5,15.5,32,0,flags,.69,32,seedCeilings(bitmap,flags))),JSON.stringify(late));
  ink.fill(0);flags.fill(1);
  const upper=seedCeilings(bitmap,flags),unread={width,height,get ink(){throw Error('A zero ceiling needs no exact pass');}};
  assert.equal(fastLetterSeed(unread,probe,31.5,15.5,32,0,flags,.69,32,upper),null);
 }
 assert.equal(seedCeilings({ink:ink.fill(1)},flags),null);
 assert.equal(seedCeilings({ink:new Float32Array(131073)},flags),null);
}
// Compare the projected coarse grid to direct scoring, including partial
// chunks, overlapping x/y clipping, re-projection, and an equal score floor.
{
 const gridFor=vm.runInNewContext(extract(' function probeFits(',' function rasterBenefit(')+';baseSeedGrid',context);
 const w=48,h=39,bitmap={width:w,height:h,ink:Float32Array.from({length:w*h},(_,i)=>i%2?.9375:.625)};
 const bounds={x:0,y:0,width:w,height:h},step=3;
 for(const count of [25,96]){
  const probe=probeData(Float32Array.from({length:count*2},(_,i)=>((i*13%31)-15)/32));
  const grid=gridFor(bitmap,probe,bounds,step);
  for(const rotation of [-180,-90,-15,0,45,90,165]){
   const size=16,c=Math.cos(rotation*Math.PI/180)*size,s=Math.sin(rotation*Math.PI/180)*size;
   grid.project(c,s);
   for(let cy=0;cy<=h;cy+=step)for(let cx=0;cx<=w;cx+=step){
    const pose={cx,cy,size,rotation},full=referenceScore(bitmap,probe.pts,pose,null,wide.pts);
    for(const floor of [.52,full.score]){
     const expected=full.score>floor&&full.visible>.92?full:null;
     assert.equal(JSON.stringify(grid.score(wide,cx,cy,c,s,size,floor)),JSON.stringify(expected));
    }
   }
  }
 }
 // Thirteen of 25 samples exactly meet the strict seed floor. Even a
 // faint fourteenth sample must survive both the row and column bounds.
 for(const vertical of [false,true])for(const faint of [0,1/4096]){
  const ink=new Float32Array(w*h),line={width:w,height:h,ink};
  for(let i=0;i<14;i++)ink[vertical?(6+i)*w+24:18*w+12+i]=i<13?1:faint;
  const probe=probeData(Float32Array.from({length:50},(_,i)=>i%2?0:((i>>1)-12)/32));
  let reads=0;
  const watched=new Proxy(ink,{get(a,i){reads++;return a[i];}});
  const grid=gridFor({...line,ink:watched},probe,{...bounds,count:13},step);
  for(const rotation of [0,90,-180,90,0]){
   const size=32,c=Math.cos(rotation*Math.PI/180)*size,s=Math.sin(rotation*Math.PI/180)*size;
   grid.project(c,s,.52);
   for(let cy=0;cy<=h;cy+=step)for(let cx=0;cx<=w;cx+=step){
    const full=referenceScore(line,probe.pts,{cx,cy,size,rotation},null);
    reads=0;const actual=grid.score(null,cx,cy,c,s,size,.52);
    assert.equal(JSON.stringify(actual),JSON.stringify(full.score>.52&&full.visible>.92?full:null));
    if(cx===24&&cy===18&&rotation===(vertical?90:0)){
     assert.equal(!!actual,faint>0);
     if(!faint)assert.equal(reads,0,'An axis capped at the floor needs no 2D samples');
    }
   }
  }
 }
 const point=probeData(Float32Array.of(0,0)),mask=new Uint8Array(w*h).fill(1);
 for(const cx of [-.5,.49999999999999994,.5,1.4999999999999998,1.5,15.5,w-1.5,w-.5]){
  const expected=referenceScore(bitmap,point.pts,{cx,cy:15.5,size:1,rotation:0},null);
  assert.equal(JSON.stringify(hot.fastLetterSeed(bitmap,point,cx,15.5,1,0,mask,.5)),JSON.stringify(expected.visible?expected:null));
 }
}
// Inspect the ordered lists before refinement can conceal a different tied
// seed. A solid template removes the background penalty for the base tie.
{
 const captured=source.replace('const medium=scaled(bitmap,384)','return best; const medium=scaled(bitmap,384)')
  .replace('proposals.push(...top,...edgeTop);','proposals.push({top,edgeTop});')
  .replace('const factor=image.scale/coarse.scale,near=', 'return proposals; const factor=image.scale/coarse.scale,near=');
 const api=new Function('module',captured+';return module.exports;')({exports:{}});
 const solid={width:96,height:96,ink:new Float32Array(96*96).fill(1)};
 const detector=api.create({...templates,letters:{},base:{...templates.base,alpha:new Float32Array(templates.base.width*templates.base.height).fill(1)}});
 const best=detector.detectGroups(solid,{noSplit:true});
 assert.equal(best.length,64);assert(best.every(p=>p.score===1));
 assert.deepEqual(best,detector.detectGroups(solid,{noSplit:true,coarsePruning:false}));
 const letters=api.create({...templates,letters:{A:templates.letters.A,Z:templates.letters.Z}});
 for(const rotation of [-30,90]){
  const base={cx:48,cy:48,size:72,rotation},lists=letters.fitGroup(solid,base);
  assert.deepEqual(lists,letters.fitGroup(solid,base,{coarsePruning:false}));
  assert.equal(lists.length,2);
  for(const {top,edgeTop} of lists)for(const list of [top,edgeTop]){
   assert.equal(list.length,8);assert(list.every(p=>p.score===1));
  }
 }
}
// Joint scoring uses unrounded bilinear values, even for pixels already
// covered by another pose. Use the original full rectangle as the oracle.
{
 const raster=new Function('rad',extract(' function sample(',' function scaled(')+extract(' function asset(',' function support(')+extract(' function rasterBenefit(',' function create(assets)')+';return rasterBenefit;')(context.rad);
 const w=53,h=39,bitmap={width:w,height:h,ink:Float32Array.from({length:w*h},(_,i)=>i%11/10)};
 const other=Float32Array.from(bitmap.ink,(_,i)=>i%3===0?1:.24);
 const data=new Uint8Array(35*23*4);
 for(const j of [0,1,30,31,32,34,35,63,64,66,202,258,770,803,804])data[j*4+3]=255;
 data[127*4+3]=1;data[128*4+3]=2;
 const owned=kernel.asset({width:35,height:23,data}),mutable=owned.ink.slice();
 const live=kernel.asset({width:35,height:23,alpha:mutable});
 mutable[500]=1;
 for(const t of [owned,live])for(const rotation of [0,90,-31.75,179.99])for(const cx of [3.25,26.5]){
  const p={cx,cy:19.5,rotation,size:35},c=Math.cos(context.rad(rotation)),s=Math.sin(context.rad(rotation));
  const expected=[],values=[],ids=[],actual=[];let sum=0;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const dx=x-cx,dy=y-p.cy,v=sample(t,dx*c+dy*s+17.5,-dx*s+dy*c+11.5);
   if(v<=.005)continue;
   const j=y*w+x,b=other[j],target=bitmap.ink[j];expected.push(j);values.push(v);
   if(v>b)sum+=(target-b)**2-(target-Math.max(v,b))**2;
  }
  assert.equal(raster(t,p,bitmap,other,ids,actual),sum);
  assert.equal(raster(t,p,bitmap,other),sum);
  assert.deepEqual(ids,expected);assert.deepEqual(actual,values);
 }
}
// Scanline pruning must retain every sample in row order, including
// covered pixels, with the same unrounded values as a full rectangle.
{
 const raster=new Function('rad',extract(' function sample(',' function scaled(')+extract(' function asset(',' function support(')+extract(' function rasterBenefit(',' function create(assets)')+';return rasterBenefit;')(context.rad);
 const data=new Uint8Array(43*31*4);
 for(let y=7;y<=22;y++)for(let x=9;x<=32;x++)if(x===9||y===22||x===32||y===7||x===y)data[(y*43+x)*4+3]=(x+y)%3?255:2;
 const t=kernel.asset({width:43,height:31,data,pivotX:.36,pivotY:.61});
 const full=kernel.asset({...t,alpha:t.ink});
 assert(t.cells&&!full.cells);
 const bitmap={width:57,height:49,ink:Float32Array.from({length:57*49},(_,i)=>i%17/16)};
 const other=Float32Array.from(bitmap.ink,(_,i)=>i%4?.125:1);
 for(const rotation of [0,1e-12,38,-44,90-1e-12,90,90+1e-12,-90,137,-150,180,271]){
  for(const [cx,cy,size] of [[28.5,24.5,43],[1,4,26.25],[53.75,47,68],[29,25,11.75]]){
   const p={cx,cy,size,rotation},ids=[],values=[],refIds=[],refValues=[];
   const expected=raster(full,p,bitmap,other,refIds,refValues);
   assert.equal(raster(t,p,bitmap,other,ids,values),expected);
   assert.equal(raster(t,p,bitmap,other),expected);
   assert.deepEqual(ids,refIds);assert.deepEqual(values,refValues);
  }
 }
}
// Fixed-position independent ink must see the exact Float32 base mask,
// including values that round up to .25 and edits to borrowed alpha.
{
 const a={width:32,height:32,alpha:new Float64Array(1024).fill(.25-1e-9)};
 a.alpha.fill(1,0,32);
 const b={width:8,height:8,alpha:new Float32Array(64).fill(1)},points=referencePoints(kernel.asset(b),1800,false);
 const local=E.create({base:a,letters:{A:b},path:F.path}),bitmap={width:48,height:40,ink:Float32Array.from({length:1920},(_,i)=>i%7/6)};
 for(const value of [.25-1e-9,.249,.25])for(const rotation of [0,27.5])for(const x of [16,1,39]){
  a.alpha.fill(value,32);
  const base={cx:16,cy:16,size:32,rotation},item={letter:'A',x,y:16,size:10,rotation:-rotation};
  const result=referenceScore(bitmap,points,{...item,cx:x,cy:item.y},{ink:referenceMask(kernel.asset(a),base,bitmap)});
  assert.deepEqual(local.measurePlacement(bitmap,base,item),{overlap:result.support,independent:result.uniqueFraction>=.15?result.uniqueSupport:null,independentFraction:result.uniqueFraction,visible:result.visible});
 }
}
console.log('PASS Siren speed kernels: '+maskChecks+' exact rasters, cached probe coordinates, 20000 seed and score bounds, exact detect/fit outputs, final-step floors, tie order and invalid ink fallback.');
