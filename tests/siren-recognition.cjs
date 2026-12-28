/* Real pixels and Node/worker doubles, not browser QA. */
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const E=require('../src/siren-recognition.js'),Scan=require('../src/siren-scan.js'),C=require('../src/siren-core.js'),F=require('./siren-fixture.cjs'),decodePNG=require('./png.cjs');
const decode=a=>({...a,...decodePNG(Buffer.from(a.src.split(',')[1],'base64'))});
const templates={base:decode(F.assets.base),letters:Object.fromEntries(Object.entries(F.assets.letters).map(([k,a])=>[k,decode(a)])),path:F.path},engine=E.create(templates);
const inside=E.createRecognitionBoundary(templates.base,templates.path);
function assertBounded(result){for(const item of result.items){assert.equal(item.method,'joint-pixel');assert(item.candidates.length<=3);assert(inside(result.base,item),'Outside locator entered result');for(const c of item.candidates)assert(inside(result.base,c),'Outside alternative entered result');}return result;}
function sample(bitmap,x,y){const {width:w,height:h,ink:a}=bitmap;if(x<0||y<0||x>w-1||y>h-1)return 0;const ix=x|0,iy=y|0,dx=x-ix,dy=y-iy,j=iy*w+ix,xx=ix<w-1?1:0,yy=iy<h-1?w:0;return a[j]*(1-dx)*(1-dy)+a[j+xx]*dx*(1-dy)+a[j+yy]*(1-dx)*dy+a[j+xx+yy]*dx*dy;}
function arranged(text){const g=C.fromText(text).groups[0];F.geometry.arrange(g);return g;}
function synthetic(text){return render([arranged(text)]);}
function render(groups,width=600){
 const height=width,ink=new Float32Array(width*height);
 function draw(a,cx,cy,size,rotation){const bitmap={width:a.width,height:a.height,ink:Float32Array.from({length:a.width*a.height},(_,i)=>a.data[i*4+3]/255)},rad=rotation*Math.PI/180,c=Math.cos(rad),s=Math.sin(rad),scale=a.width/size;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){const dx=x-cx,dy=y-cy,v=sample(bitmap,(dx*c+dy*s)*scale+a.width*a.pivotX,(-dx*s+dy*c)*scale+a.height*a.pivotY);ink[y*width+x]=Math.max(ink[y*width+x],v);}}
 for(const g of groups){
  draw(templates.base,g.cx,g.cy,g.baseSize,g.baseRotation);
  for(const i of g.items)draw(templates.letters[i.letter],i.x,i.y,i.size,C.rotationFor(g,i));
 }
 return {width,height,ink};
}
function reading(result){if(!result.base)return '';const points=F.geometry.basePoints({...result.base,baseSize:result.base.size,baseRotation:result.base.rotation});return result.items.map(i=>({letter:i.letter||'?',at:F.geometry.crossings(points,{...i,letter:i.letter||i.candidates[0]?.letter})[0]?.at??Infinity})).sort((a,b)=>a.at-b.at).map(i=>i.letter).join('');}
function image(bitmap){return {width:bitmap.width,height:bitmap.height,data:Uint8Array.from({length:bitmap.width*bitmap.height*4},(_,i)=>i%4===3?255:Math.round(255*(1-bitmap.ink[i>>2])))};}
assert.equal(engine.fitGroup({width:200,height:200,ink:new Float32Array(40000)}).base,null);
assert.equal(engine.fitGroup(engine.binarize(templates.base)).items.length,0);
// Fixed-pose overlap scores source pixels only: moving the template must not refit it.
const poseGroup=C.fromText('A').groups[0];F.geometry.arrange(poseGroup);
const poseItem={...poseGroup.items[0],rotation:C.rotationFor(poseGroup,poseGroup.items[0])};
const poseBase={cx:poseGroup.cx,cy:poseGroup.cy,size:poseGroup.baseSize,rotation:poseGroup.baseRotation};
const poseBitmap=synthetic('A'),matched=engine.measurePlacement(poseBitmap,poseBase,poseItem),shifted=engine.measurePlacement(poseBitmap,poseBase,{...poseItem,x:poseItem.x+40});
assert(matched.overlap>.9);assert(matched.independent>.85);assert(shifted.overlap<matched.overlap-.15);assert(shifted.independent<matched.independent-.3);
assert.equal(engine.measurePlacement({width:600,height:600,ink:new Float32Array(360000)},poseBase,poseItem).overlap,0);
// Independent open-polyline check in source pixels. Project onto the locator
// ray and its normal. Positive offsets lie beyond the outermost crossing.
function radialOffset(base,item){
 const {cx,cy}=base,dx=item.x-cx,dy=item.y-cy,r=Math.hypot(dx,dy);
 const points=F.geometry.basePoints({cx,cy,baseSize:base.baseSize??base.size,baseRotation:base.baseRotation??base.rotation});
 let outer=-Infinity,prevAlong,prevSide;
 for(const p of points){
  const x=p.x-cx,y=p.y-cy,along=(x*dx+y*dy)/r,side=x*dy-y*dx;
  if(side===0)outer=Math.max(outer,along);
  if(prevSide*side<0)outer=Math.max(outer,prevAlong+(along-prevAlong)*prevSide/(prevSide-side));
  prevAlong=along;prevSide=side;
 }
 assert(outer>0);
 return r-outer;
}
function checkLocators(g,result,count){
 assert(result.base);assert.equal(result.items.length,count);
 const used=new Set(),points=F.geometry.basePoints(g);
 const fitted=F.geometry.basePoints({...result.base,baseSize:result.base.size,baseRotation:result.base.rotation});
 let previous=-1,previousFit=-1;
 for(const [k,source] of g.items.entries()){
  const at=F.geometry.crossings(points,source)[0]?.at;
  assert(at>previous,'Fixture must have six ordered ink contacts');previous=at;
  // A missing glyph has no fitted centre. Test the source centre against
  // both bases, then independently check the actual fits and all rivals.
  for(const base of [g,result.base]){
   assert.equal(radialOffset(base,source)<=(base.baseSize??base.size)*.025,k<count);
   assert.equal(inside(base,source),k<count);
  }
  const match=result.items.find(i=>Math.hypot(i.x-source.x,i.y-source.y)<2);
  if(k>=count){assert(!match);continue;}
  assert(match&&!used.has(match),'Each source locator needs its own fit');
  used.add(match);assert.equal(match.letter,source.letter);
  // A missing crossing would sort last and could masquerade as a correct sixth.
  const fitAt=F.geometry.crossings(fitted,match)[0]?.at;
  assert(fitAt>previousFit,'Fitted ink contacts must exist in source order');previousFit=fitAt;
  for(const p of [match,...match.candidates])assert(radialOffset(result.base,p)<=result.base.size*.025);
 }
}
function checkLegacy(text,result,offset){
 const g=arranged(text);
 assert(Math.abs(radialOffset(g,g.items.at(-1))-offset)<1e-6);
 checkLocators(g,result,5);
}
// Pixel-refining the base now places C inside its actual final boundary.
// v1.9.2's slightly displaced base omitted C (ABDE); F and the last repeated A
// remain excluded, including with the narrow recognition allowance.
let repeated;
for(const [text,expected] of [['A','A'],['ABCDEF','ABCDE'],['AAAAAA','AAAAA']]){
 const result=assertBounded(engine.fitGroup(synthetic(text)));
 assert.equal(reading(result),expected);assert.equal(result.items.length,expected.length);
 assert(result.items.every(i=>i.candidates.length===3));
 if(text==='AAAAAA')repeated=result;
 if(text.length===6)checkLegacy(text,result,text==='ABCDEF'?52:26);
}
const uncertain=assertBounded(engine.fitGroup(synthetic('MNOPQR')));assert.equal(reading(uncertain),'MNOPQ');
assert.equal(uncertain.items.filter(i=>i.letter==='P').length,1,'The admitted near-boundary O must not become a second wrong P');
assert(uncertain.items.filter(i=>!i.letter).every(i=>i.candidates.length>=1&&i.candidates.length<=3));
checkLegacy('MNOPQR',uncertain,26);
// Place the last locator in the generator's 500px frame, then transform the
// whole group. Source positions and letters are used only to render and score.
function checkSix([text,dx,dy,size,rotation],{count=6,neighbor=false,side=600}={}){
 const g=arranged(text),groups=[g],angle=rotation*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
 Object.assign(g.items.at(-1),{x:g.cx+dx,y:g.cy+dy});
 const scale=size/500;
 for(const i of g.items){
  const x=i.x-g.cx,y=i.y-g.cy;
  i.x=side/2+scale*(x*c-y*s);i.y=side/2+scale*(x*s+y*c);
 }
 Object.assign(g,{cx:side/2,cy:side/2,baseSize:size,baseRotation:rotation});
 for(const i of g.items){i.size=C.glyphSize(g);C.orient(g,i);}
 if(neighbor){
  // A facing glyph and part of its own base enter the crop from the right.
  const h=arranged('B'),i=h.items[0];
  Object.assign(h,{cx:g.cx+.91*size,cy:g.cy,baseSize:size});
  Object.assign(i,{x:h.cx-.42*size,y:h.cy,size:C.glyphSize(h)});C.orient(h,i);
  assert(i.x<side&&inside(h,i)&&!inside(g,i));groups.push(h);
 }
 const bitmap=render(groups,side);
 if(neighbor){
  const alone=render([g],side);
  assert(bitmap.ink.some((v,k)=>v>alone.ink[k]+.5),'Neighbor must contribute ink');
 }
 const result=assertBounded(engine.fitGroup(bitmap));
 assert.equal(reading(result),text.slice(0,count));checkLocators(g,result,count);
 if(neighbor)assert(!inside(result.base,groups[1].items[0]));
}
for(const layout of [
 ['GHIJKL',-175,147,460,0],['STUVWX',-213,38,440,17],['KXWFGT',-216,-19,480,-19],
 ['GHJKXA',-201,-35,450,32],['ZDWCBU',-199,73,425,11],['PJELWV',-217,38,475,-24]
])checkSix(layout);
// The same first five must survive with spare capacity for a false sixth.
checkSix(['GHIJKL',-195,164,460,0],{count:5});
checkSix(['GHIJKL',-195,164,460,0],{count:5,neighbor:true});
checkSix(['GHJKXA',-201,-35,450,32],{neighbor:true});
// Both centres pass the spacing check, but each rival window also reaches
// the other centre. A stronger repeated glyph must not occupy both slots.
for(const text of ['AA','NN','AN','A']){
 const g=C.fromText(text).groups[0];
 Object.assign(g,{cx:180.25,cy:179.75,baseSize:268});
 for(const [k,i] of g.items.entries()){
  i.size=C.glyphSize(g);i.x=g.cx+(k-.5)*.32*i.size;i.y=g.cy+.19*g.baseSize;C.orient(g,i);
  assert(inside(g,i));
 }
 const bitmap=render([g],360),result=assertBounded(engine.fitGroup(bitmap));
 assert.equal(result.items.length,g.items.length,'One fit per independent location');
 for(const source of g.items){
  const fit=result.items.find(i=>Math.hypot(i.x-source.x,i.y-source.y)<2);
  assert.equal(fit?.letter,source.letter);
  assert(fit.score>=.86&&fit.margin>=.08);
 }
}
// Same small crop on both sides of the allowance. The source moves only
// 0.428 px. An unconditional second fit can pull the outside M into the band.
const bearing=171.25*Math.PI/180,ux=Math.cos(bearing),uy=Math.sin(bearing);
const reference={cx:300,cy:300,baseSize:500,baseRotation:0};
const outer=1-radialOffset(reference,{x:reference.cx+ux,y:reference.cy+uy});
for(const [offset,count] of [[12.25,6],[13.25,5]]){
 const r=outer+offset;
 checkSix(['QZVDGM',r*ux,r*uy,214,-18],{side:300,count});
}
// A quarter-pixel fit can strand the strongest reconstruction just
// outside the line. The two IT crops differ by only 0.276 source pixels.
for(const [text,bearing,size,rotation,side,fx,fy,offset] of [
 ['LB',164,241,-13,357,.24,.15,12.25],
 ['IT',184,230,11,340,.45,.23,12.2],
 ['IT',184,230,11,340,.45,.23,12.8],
 ['CE',163,224,8,332,-.35,.43,12.5]
]){
 const g=arranged(text),angle=bearing*Math.PI/180,x=Math.cos(angle),y=Math.sin(angle);
 const r=1-radialOffset(g,{x:g.cx+x,y:g.cy+y})+offset;
 Object.assign(g.items[1],{x:g.cx+r*x,y:g.cy+r*y});
 const a=rotation*Math.PI/180,c=Math.cos(a),s=Math.sin(a),scale=size/500;
 const cx=side/2+fx,cy=side/2+fy;
 for(const i of g.items){
  const dx=i.x-g.cx,dy=i.y-g.cy;
  i.x=cx+scale*(dx*c-dy*s);i.y=cy+scale*(dx*s+dy*c);
 }
 Object.assign(g,{cx,cy,baseSize:size,baseRotation:rotation});
 for(const i of g.items){i.size=C.glyphSize(g);C.orient(g,i);}
 const result=assertBounded(engine.fitGroup(render([g],side)));
 assert.equal(inside(g,g.items[1]),offset<=12.5);
 if(offset<12.5)checkLocators(g,result,2);
 // Preserve an existing legal fit at equality. Beyond the limit an
 // unrelated unresolved rival is allowed, never a second confirmation.
 const confirmed=result.items.filter(i=>i.letter);
 assert.equal(confirmed.length,offset<=12.5?2:1);
 for(const source of g.items.slice(0,confirmed.length)){
  const fit=confirmed.find(i=>Math.hypot(i.x-source.x,i.y-source.y)<2);
  assert.equal(fit?.letter,source.letter);
  assert(fit.score>=.86&&fit.margin>=.08);
 }
}
assert.equal(E.create({...templates,letters:{}}).fitGroup(poseBitmap,poseBase).items.length,0);
const single=E.create({...templates,letters:{A:templates.letters.A}}).fitGroup(poseBitmap,poseBase);assert.equal(single.items.length,1);assert.equal(single.items[0].letter,null);assert.equal(single.items[0].margin,0);
// Pixel fitting has separate rotation metadata; it survives saves, then expires on geometry edits.
const doc=C.create('review'),g=C.addGroup(doc);g.image='data:image/png;base64,AAAA';Object.assign(g,{cx:repeated.base.cx,cy:repeated.base.cy,baseSize:repeated.base.size,baseRotation:repeated.base.rotation});
for(const raw of repeated.items){const i=C.add(g,raw.letter,raw);i.size=raw.size;i.fit={rotation:raw.rotation,score:raw.score,candidates:raw.candidates};}
g.items[0].fit.method='joint-pixel';
assert.equal(C.decode(doc).groups[0].items[0].fit.method,'joint-pixel');
const invalidMethod=structuredClone(doc);invalidMethod.groups[0].items[0].fit.method='unknown';assert.throws(()=>C.decode(invalidMethod));
assert.equal(C.read(doc,g=>F.geometry.analyze(g,true)).text,'AAAAA');
const restored=C.decode(doc);assert.deepEqual(restored.groups[0].items[0].fit,g.items[0].fit);C.move(restored.groups[0],restored.groups[0].items[0],{x:200,y:200});assert(!restored.groups[0].items[0].fit);
const movedSave=C.decode(restored),restoreGroup=movedSave.groups[0],restoreItem=restoreGroup.items[0];assert(C.resetPosition(restoreGroup,restoreItem));assert.deepEqual(restoreItem.fit,g.items[0].fit);assert.equal(restoreItem.x,g.items[0].x);
restoreItem.positionLocked=true;const lockState=JSON.stringify(restoreItem);assert.equal(C.move(restoreGroup,restoreItem,{x:0,y:0}),false);assert.equal(C.resetPosition(restoreGroup,restoreItem),false);assert.equal(JSON.stringify(restoreItem),lockState);assert(C.decode(movedSave).groups[0].items[0].positionLocked);
for(const mutate of [i=>i.positionLocked='yes',i=>i.resetPose.x=NaN,i=>i.resetPose.fit.candidates[0].score=2,i=>i.resetPose.resetPose={},i=>i.resetPose.rotationMode='manual']){const bad=structuredClone(movedSave);mutate(bad.groups[0].items[0]);assert.throws(()=>C.decode(bad));}
const manual=structuredClone(doc);manual.groups[0].items[0].manualAdded=true;assert.equal(C.decode(manual).groups[0].items[0].manualAdded,true);
manual.groups[0].items[0].manualAdded='yes';assert.throws(()=>C.decode(manual));
const resized=C.decode(doc);C.resizeBase(resized.groups[0],400);assert(resized.groups[0].items.every(i=>!i.fit));
const changed=C.decode(doc);C.reorient(changed.groups[0]);assert(changed.groups[0].items.every(i=>!i.fit));
for(const mutate of [i=>i.fit.rotation=Infinity,i=>i.fit.candidates[0].score=2,i=>i.fit.candidates[0].letter='<script>',i=>i.fit.candidates[0].x=-2]){const invalid=structuredClone(doc);mutate(invalid.groups[0].items[0]);assert.throws(()=>C.decode(invalid));}
const old=structuredClone(doc);old.version=3;assert(C.decode(old).groups[0].items.every(i=>!i.fit));
let actual=synthetic('A');
if(process.env.SIREN_REAL_FIXTURE){
 const raw=decodePNG(fs.readFileSync(process.env.SIREN_REAL_FIXTURE));actual=engine.binarize(raw);assert.equal(reading(assertBounded(engine.fitGroup(actual))),'BDAE');
 const inverse={...raw,data:Uint8Array.from(raw.data,(v,i)=>i%4===3?v:255-v)};assert.equal(reading(assertBounded(engine.fitGroup(engine.binarize(inverse)))),'BDAE');
 console.log('PASS supplied real BDAEFC crop: near-boundary E admitted; farther F/C excluded, both polarities.');
}
// Exercise the actual self-contained worker program and local group crop coordinates.
const width=actual.width*2+30,height=actual.height,ink=new Float32Array(width*height);
for(let y=0;y<height;y++)for(let x=0;x<actual.width;x++)ink[y*width+x]=ink[y*width+x+actual.width+30]=actual.ink[y*actual.width+x];
const messages=[],scope={self:{postMessage:m=>messages.push(m)}};new Function('self',Scan.workerSource(E.workerSource()))(scope.self);
scope.self.onmessage({data:{templates,image:image({width,height,ink}),operation:'detect',limit:20}});
// The doubled real image's automatic crop changes the search grid; it still
// misses E in both groups. Preserve the measured BDA baseline, not an invented
// promise that admitting an edge pose guarantees it will always be discovered.
const message=messages.at(-1);assert(!message.error,message.error);assert.equal(message.result.length,2);assert(message.result.every(r=>reading(assertBounded(r))===(process.env.SIREN_REAL_FIXTURE?'BDA':'A')));
// Transport cancellation rejects and ignores an old worker response.
(async()=>{const workers=[];class WorkerDouble{constructor(){workers.push(this);}terminate(){this.terminated=true;}postMessage(p){this.payload=p;}}
 const client=Scan.create({engineSource:E.workerSource(),WorkerClass:WorkerDouble});const pending=client.run({image:{}});const rejected=assert.rejects(pending,/取消/);client.cancel();await rejected;assert(workers[0].terminated);
 const second=client.run({image:{}});workers[0].onmessage({data:{result:['stale']}});workers[1].onmessage({data:{result:['new']}});assert.deepEqual(await second,['new']);
 console.log('PASS Siren image-only recognition: empty/base-only negatives, single/repeated/six-source combinations with bounded tolerance, rivals, fit metadata, two-group worker, cancellation.');
})().catch(e=>{console.error(e);process.exitCode=1;});
