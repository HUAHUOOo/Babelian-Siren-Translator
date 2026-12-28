const assert=require('node:assert/strict'),OCR=require('../src/ocr-engine.js'),{masks,draw}=require('./ocr.cjs');
function blur(image){
 const data=new Uint8Array(image.data.length);
 for(let y=0;y<image.height;y++)for(let x=0;x<image.width;x++)for(let c=0;c<4;c++){
  let sum=0;for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++)sum+=image.data[(Math.max(0,Math.min(image.height-1,y+j))*image.width+Math.max(0,Math.min(image.width-1,x+i)))*4+c]*(i?1:2)*(j?1:2);
  data[(y*image.width+x)*4+c]=Math.round(sum/16);
 }return {...image,data};
}
(async()=>{
 const ids=masks.map(m=>m.id),lines=[ids.slice(0,19),ids.slice(19,38),ids.slice(38)];
 // Exact inverse angles still leave soft, partially covered source pixels.
 // Only the pending order can change, never the boxes, scores or decisions.
 {
  const {transformImage}=require('../src/photo-prep.js'),row=ids.filter((_,i)=>i%2===0);
  const src=draw([row],{height:18,gap:3});
  const image=transformImage(transformImage(src,{angle:13.5}),{angle:-13.5});
  const bytes=Buffer.from(image.data),mask=OCR.binarize(image);
  const native=await OCR.recognize(image,masks,{threshold:mask.threshold});
  const before=native.lines[0].tokens;
  assert.deepEqual([before[5].id,before[20].id],['u','E']);
  const expected=before.map((t,i)=>{
   if(i!==5&&i!==20)return t;
   const choice=t.candidates[1];
   assert(!t.certain&&choice.id===row[i]);
   return {...t,id:choice.id,score:choice.score,candidates:[choice,...t.candidates.filter(c=>c!==choice)]};
  });
  const vectorProfile=require('../scripts/apk-resources.cjs').load(require('node:path').resolve(__dirname,'..')).recognition;
  for(const options of [{},{vectorProfile}]){
   const result=await OCR.recognize(image,masks,options);
   assert.deepEqual(result.lines,[{...native.lines[0],tokens:expected}]);
  }
  // Erasing partial coverage while preserving the binary mask removes the evidence.
  const hard={...image,data:image.data.map((v,i)=>i%4===3?v:mask.data[i>>>2]?35:244)};
  assert.deepEqual(OCR.binarize(hard).data,mask.data);
  assert.deepEqual((await OCR.recognize(hard,masks)).lines,native.lines);
  const coarse=await OCR.recognize(image,masks,{detail:false});
  assert.deepEqual(coarse.lines,(await OCR.recognize(image,masks,{detail:false,threshold:mask.threshold})).lines);
  const tied=[...masks,{...masks.find(m=>m.id===row[5]),id:'twin'}];
  assert.equal((await OCR.recognize(image,tied)).lines[0].tokens[5].id,before[5].id);
  const opaque=masks.map((m,i)=>({...m,id:'shape-'+i}));
  const inverse={...image,data:image.data.map((v,i)=>i%4===3?v:255-v)};
  const other=await OCR.recognize(inverse,opaque);
  assert.deepEqual(other.lines[0].tokens.map(t=>[t.id,t.box,t.certain]),expected.map(t=>[opaque[ids.indexOf(t.id)].id,t.box,t.certain]));
  assert.deepEqual(Buffer.from(image.data),bytes);
 }
 // A blurred low-contrast band can look like two shorter strokes. Its
 // column mass still disagrees, even though the native result is certain.
 {
  const row=['the','a_word','I','and','K','u','A','G'];
  const src=blur(draw([row],{height:34,gap:4}));
  const image={...src,data:src.data.map((v,i)=>i%4===3?v:Math.round(196-(244-v)*32/209))};
  const bytes=Buffer.from(image.data),mask=OCR.binarize(image);
  const native=await OCR.recognize(image,masks,{threshold:mask.threshold});
  const [old,...others]=native.lines[0].tokens,choice=old.candidates[2];
  assert(old.certain&&old.id==='a_word'&&choice.id==='the');
  assert(others[0].certain&&others[0].id==='a_word');
  const vectorProfile=require('../scripts/apk-resources.cjs').load(require('node:path').resolve(__dirname,'..')).recognition;
  for(const opts of [{},{vectorProfile}]){
   const result=await OCR.recognize(image,masks,opts);
   const [tip,...rest]=result.lines[0].tokens;
   assert.deepEqual(tip,{...old,id:choice.id,score:choice.score,certain:false,candidates:[choice,...old.candidates.filter(c=>c!==choice)]});
   assert.deepEqual(rest,others);
  }
  // Keep the binary image identical but contradict the gray projection.
  const cut={...image,data:image.data.slice()},b=old.box;
  for(let y=b.y;y<b.y+10;y++)for(let x=b.x+Math.ceil(b.width/2);x<b.x+b.width;x++){
   const k=4*(y*image.width+x);
   cut.data.fill(mask.data[k/4]?164:184,k,k+3);
  }
  assert.deepEqual(OCR.binarize(cut).data,mask.data);
  assert.deepEqual((await OCR.recognize(cut,masks)).lines,native.lines);
  const tied=[...masks,{...masks.find(m=>m.id===choice.id),id:'twin'}];
  const tie=await OCR.recognize(image,tied);
  assert.deepEqual(tie.lines,(await OCR.recognize(image,tied,{threshold:mask.threshold})).lines);
  const inverse={...image,data:image.data.map((v,i)=>i%4===3?v:255-v)};
  const opaque=masks.map((m,i)=>({...m,id:'band-'+i}));
  const other=await OCR.recognize(inverse,opaque);
  assert.deepEqual(other.lines[0].tokens.slice(0,2).map(t=>[t.id,t.box,t.certain]),[
   [opaque[ids.indexOf(row[0])].id,b,false],[opaque[ids.indexOf(row[1])].id,others[0].box,true]]);
  assert.deepEqual(Buffer.from(image.data),bytes);
 }
 // Two separate tips disappear at the native threshold. Their correct
 // shape isn't in the tight box's shortlist. The genuine neighbour stays.
 {
  const row=['K','u','A','B','C','D'],src=draw([row],{height:43,gap:3});
  const image={...src,data:src.data.slice()};
  for(let y=1;y<src.height-1;y++)for(let x=1;x<src.width-1;x++){
   const k=4*(y*src.width+x);
   let sum=0;
   for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++)sum+=src.data[k+4*(j*src.width+i)];
   image.data.fill(Math.round(sum/9),k,k+3);
  }
  const bytes=Buffer.from(image.data),mask=OCR.binarize(image);
  const native=await OCR.recognize(image,masks,{threshold:mask.threshold});
  const old=native.lines[0].tokens,b=old[0].box;
  assert.equal(old[0].id,'u');assert(!old[0].candidates.some(c=>c.id==='K'));
  const result=await OCR.recognize(image,masks),now=result.lines[0].tokens;
  assert.deepEqual(now.map(t=>t.id),row);
  assert.deepEqual(now.slice(1),old.slice(1));assert(now[1].certain);
  const [choice]=OCR.matchDescriptor(OCR.describe(mask,b),OCR.prepareTemplates(masks.filter(m=>m.id===row[0])));
  assert.deepEqual(now[0],{...old[0],id:choice.id,score:choice.score,candidates:[choice,...old[0].candidates.slice(0,4)]});
  assert(!now[0].certain&&!now[0].manual);
  const opaque=masks.map((m,i)=>({...m,id:'pair-'+i}));
  const inverse={...image,data:image.data.map((v,i)=>i%4===3?v:255-v)};
  const other=await OCR.recognize(inverse,opaque);
  assert.deepEqual(other.lines[0].tokens.map(t=>[t.id,t.box,t.certain]),now.map(t=>[opaque[ids.indexOf(t.id)].id,t.box,t.certain]));
  // Erase either tip, interrupt both or bridge the two outside the box.
  // None of these changes is visible to the original binary descriptor.
  for(const variant of ['upper','lower','gap','bridge']){
   const cut={...image,data:image.data.slice()};
   for(let y=0;y<b.height;y++)for(let x=0;x<14;x++){
    if(variant==='upper'&&y>=28||variant==='lower'&&y<28||variant==='gap'&&x!==2||
       variant==='bridge'&&(x!==4||y<21||y>34))continue;
    const k=4*((b.y+y)*image.width+b.x+b.width+x);
    cut.data.fill(variant==='bridge'?174:244,k,k+3);
   }
   assert.deepEqual(OCR.binarize(cut).data,mask.data);
   assert.deepEqual((await OCR.recognize(cut,masks)).lines,native.lines,variant);
  }
  assert.deepEqual(Buffer.from(image.data),bytes);
 }
 // A short, soft tip can shrink the tight box to the width of a different
 // glyph. Keep the genuine narrow neighbour, including its confirmation.
 {
  const image=blur(draw(lines,{height:34,gap:1})),bytes=Buffer.from(image.data);
  const result=await OCR.recognize(image,masks),tokens=r=>r.lines.flatMap(l=>l.tokens);
  const native=await OCR.recognize(image,masks,{threshold:result.threshold,polarity:result.polarity});
  const before=tokens(native),after=tokens(result);
  assert.deepEqual(after.map(t=>t.box),before.map(t=>t.box));
  assert.deepEqual(after.map(t=>t.id),ids);
  assert.deepEqual(result.lines[2].tokens.slice(15,17).map(t=>[t.id,t.certain]),[['the',false],['a_word',true]]);
  for(const [i,t] of after.entries()){
   const old=before[i];
   if(old.certain&&old.id===ids[i])assert(t.certain,'Keep correct confirmations');
   if(t.id!==old.id){
    assert(!t.certain&&!t.manual);
    const choice=old.candidates.find(c=>c.id===t.id);
    assert.deepEqual(t.candidates,[choice,...old.candidates.filter(c=>c!==choice)]);
    assert.equal(t.score,choice.score);
   }
  }
  const opaque=masks.map((m,i)=>({...m,id:'shape-'+i}));
  const inverse={...image,data:Uint8Array.from(image.data,(v,i)=>i%4===3?v:255-v)};
  const other=await OCR.recognize(inverse,opaque);
  assert.deepEqual(tokens(other).map(t=>[t.id,t.certain]),after.map((t,i)=>[opaque[i].id,t.certain]));
  assert.deepEqual(Buffer.from(image.data),bytes);
 }
 // The web app supplies multi-resolution vectors. A faint trailing tip
 // survives in grayscale on otherwise sharp rows. No new confirmations.
 {
  const vectorProfile=require('../scripts/apk-resources.cjs').load(require('node:path').resolve(__dirname,'..')).recognition;
  const row=['the','a_word','and','I'];
  for(const height of [28,34]){
   const image=draw([row],{height,gap:2,noise:true}),bytes=Buffer.from(image.data);
   const before=await OCR.recognize(image,masks),after=await OCR.recognize(image,masks,{vectorProfile});
   const old=before.lines[0].tokens,now=after.lines[0].tokens;
   assert.deepEqual(now.map(t=>t.id),row);
   assert.deepEqual(now.slice(1),old.slice(1),'Keep similar glyphs and the genuine narrow neighbour');
   assert.equal(after.vectorReview.changed,1);
   const choice=old[0].candidates[1],tip=now[0];
   assert.equal(choice.id,tip.id);assert.equal(choice.score,tip.score);
   assert.deepEqual(tip.box,old[0].box);assert(!tip.certain&&!tip.manual);
   assert.deepEqual(tip.candidates,[choice,...old[0].candidates.filter(c=>c!==choice)]);
   assert(tip.vectorRefinement.minScore>=.94);
   assert.equal(now[1].certain,height===34);
   if(height===28)assert(now.every(t=>!t.certain));
   const renamed=masks.map((m,i)=>({...m,id:'mask-'+i})),names=new Map(masks.map((m,i)=>[m.id,renamed[i].id]));
   const opaque={...vectorProfile,variants:vectorProfile.variants.map(v=>({...v,id:names.get(v.id)}))};
   const inverse={...image,data:Uint8Array.from(image.data,(v,i)=>i%4===3?v:255-v)};
   const other=await OCR.recognize(inverse,renamed,{vectorProfile:opaque});
   assert.deepEqual(other.lines[0].tokens.map(t=>[t.id,t.box,t.certain]),now.map(t=>[names.get(t.id),t.box,t.certain]));
   const incomplete={...vectorProfile,variants:vectorProfile.variants.filter(v=>v.id!==old[0].candidates[2].id)};
   assert.deepEqual((await OCR.recognize(image,masks,{vectorProfile:incomplete})).lines,before.lines);
   assert.deepEqual(Buffer.from(image.data),bytes);
   // The same binary mask without the actual gray tip cannot justify a new ID.
   const clipped={...image,data:image.data.slice()},b=tip.box;
   for(let y=b.y;y<b.y+b.height;y++){
    const k=4*(y*image.width+b.x+b.width);
    clipped.data.fill(244,k,k+3);
   }
   assert.deepEqual(OCR.binarize(clipped).data,OCR.binarize(image).data);
   assert.deepEqual((await OCR.recognize(clipped,masks,{vectorProfile})).lines,before.lines);
  }
 }
 // Sharp inputs must not gain invented shades or new segmentation errors.
 for(const height of [30,32,34,36,38]){
  const image=draw(lines,{height,gap:1}),result=await OCR.recognize(image,masks),native=await OCR.recognize(image,masks,{threshold:result.threshold,polarity:result.polarity});
  assert.equal(result.samplingRefinement?.rows,0);assert.deepEqual(result.lines,native.lines);
 }
 const input=blur(draw([ids.slice(0,10)],{height:34,gap:3})),bytes=Buffer.from(input.data),events=[];
 const result=await OCR.recognize(input,masks,{},p=>events.push(p));assert(events.some(p=>p.pass===2),'Exercise soft-edge refinement');assert.deepEqual(Buffer.from(input.data),bytes);
 for(const l of result.lines)for(const t of l.tokens){
  assert(Object.values(t.box).every(Number.isInteger));assert(t.box.x>=0&&t.box.y>=0&&t.box.x+t.box.width<=input.width&&t.box.y+t.box.height<=input.height);
  if(t.certain&&l.sampling)assert(t.samplingStable&&t.box.height>=30);
 }
 const renamed=masks.map((m,i)=>({...m,id:'opaque-'+i})),renamedResult=await OCR.recognize(input,renamed),map=new Map(masks.map((m,i)=>[m.id,renamed[i].id]));
 assert.deepEqual(renamedResult.lines.map(l=>l.tokens.map(t=>[t.id,t.box,t.certain])),result.lines.map(l=>l.tokens.map(t=>[t.id?map.get(t.id):null,t.box,t.certain])));
 for(const options of [{threshold:result.threshold},{detail:false}])assert.equal((await OCR.recognize(input,masks,options)).samplingRefinement,undefined);
 const tiny=await OCR.recognize(blur(draw([ids.slice(0,10)],{height:24})),masks);assert.equal(tiny.samplingRefinement?.rows,0);assert(tiny.lines.flatMap(l=>l.tokens).every(t=>!t.certain));
 for(const stopAt of [1,events.filter(p=>p.pass===2).length]){
  let seen=0,cancel=false;await assert.rejects(OCR.recognize(input,masks,{cancelled:()=>cancel},p=>{if(p.pass===2&&++seen===stopAt)cancel=true;}),/取消/);
 }
 console.log('PASS soft-edge-only subpixel refinement: sharp-input preservation, opaque IDs, native integer boxes, original pixels, resolution confidence gate, manual/coarse fallback and cancellation.');
})().catch(e=>{console.error(e);process.exitCode=1;});
