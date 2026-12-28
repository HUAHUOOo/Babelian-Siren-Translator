/* Image-only row boundaries and disconnected strokes; no browser or word model. */
const assert=require('node:assert/strict'),OCR=require('../src/ocr-engine.js'),{draw,masks}=require('./ocr.cjs');
function compactRows(ids,height,gap){
 const src=draw(ids.map(id=>[id]),{height}),width=src.width,h=20+ids.length*height+(ids.length-1)*gap,data=new Uint8Array(width*h*4);
 for(let i=0;i<data.length;i+=4){data[i]=data[i+1]=data[i+2]=244;data[i+3]=255;}
 ids.forEach((id,row)=>{for(let y=0;y<height;y++)data.set(src.data.subarray(((10+row*(height+12)+y)*width)*4,((11+row*(height+12)+y)*width)*4),((10+row*(height+gap)+y)*width)*4);});
 return {width,height:h,data};
}
(async()=>{
 for(const height of [64,40])for(const mask of masks){const r=await OCR.recognize(draw([[mask.id]],{height}),masks);assert.equal(r.lines.length,1);assert.deepEqual(r.lines[0].tokens.map(t=>t.id),[mask.id]);}
 // All native masks, including vertically detached ligatures, remain one glyph.
 for(const mask of masks){const padded={width:mask.width+8,height:mask.height+8,data:new Uint8Array((mask.width+8)*(mask.height+8)*4)};padded.data.fill(255);for(let y=0;y<mask.height;y++)for(let x=0;x<mask.width;x++)for(let c=0;c<3;c++)padded.data[((y+4)*padded.width+x+4)*4+c]=mask.data[y*mask.width+x]?0:255;const r=await OCR.recognize(padded,masks);assert.equal(r.lines.length,1);assert.equal(r.lines[0].tokens[0].id,mask.id);}
 for(const gap of [1,2])for(const height of [28,40]){
  const ids=['A','b','C','d'],image=compactRows(ids,height,gap),r=await OCR.recognize(image,masks);
  assert.equal(r.lines.length,ids.length);assert.deepEqual(r.lines.map(l=>l.tokens[0].id),ids);
 }
 // Several detached glyphs share a blank scanline. Each native match must
 // stand on its own and the recovered row must stay pending review.
 {
  const ids=['and','the','a_word'],image=draw([ids],{height:64,gap:4}),bytes=Buffer.from(image.data);
  const mask=OCR.binarize(image),templates=OCR.prepareTemplates(masks),box=OCR.bounds(mask);
  const bands=OCR.rowBands(mask,false,templates),native=OCR.recognizeLine(mask,box,templates);
  assert.equal(bands.length,2);assert.deepEqual(native.map(t=>t.id),ids);assert(native.every(t=>t.certain));
  const result=await OCR.recognize(image,masks);
  assert.equal(result.lines.length,1);assert.equal(result.lines[0].segmentation.method,'detached-rows');
  assert.deepEqual(result.lines[0].box,box);
  assert.deepEqual(result.lines[0].tokens,native.map(t=>({...t,certain:false})));
  const renamed=masks.map((m,i)=>({...m,id:'opaque-'+i}));
  const inverse={...image,data:image.data.map((v,i)=>i%4===3?v:255-v)};
  const other=await OCR.recognize(inverse,renamed);
  assert.deepEqual(other.lines.map(l=>l.tokens.map(t=>[t.id,t.box,t.certain])),
   [native.map(t=>[renamed[masks.findIndex(m=>m.id===t.id)].id,t.box,false])]);
  for(const opts of [{threshold:mask.threshold},{detail:false}])assert.equal((await OCR.recognize(image,masks,opts)).lines.length,2);
  // A tie in even one column, or missing ink on one side, vetoes the join.
  const tied=[...masks,{...masks.find(m=>m.id===ids[1]),id:'twin'}];
  assert.equal((await OCR.recognize(image,tied)).lines.length,2);
  const damaged={...image,data:image.data.slice()},first=native[0].box;
  for(let y=0;y<bands[1].y;y++)for(let x=first.x;x<first.x+first.width;x++){
   const at=4*(y*image.width+x);damaged.data.fill(244,at,at+3);
  }
  assert.equal((await OCR.recognize(damaged,masks)).lines.length,2);
  assert.deepEqual(Buffer.from(image.data),bytes);
 }
 // A shared horizontal tear displaces the bottom of each glyph. Restore
 // only an existing pending choice, without borrowing the aligned score.
 {
  const ids=masks.slice(0,12).map(m=>m.id);
  function shifted(count){
   const image=draw([ids.slice(0,count)],{height:48,gap:9});
   for(let y=34;y<image.height;y++){
    const at=y*image.width*4;
    image.data.copyWithin(at,at+6*4,at+image.width*4);
   }
   return image;
  }
  const image=shifted(ids.length),bytes=Buffer.from(image.data);
  const auto=await OCR.recognize(image,masks);
  const fixed=await OCR.recognize(image,masks,{threshold:auto.threshold,polarity:auto.polarity});
  const original=fixed.lines[0].tokens,old=original[2],choice=old.candidates[1];
  assert.notEqual(old.id,ids[2]);assert.equal(choice.id,ids[2]);assert(!old.certain);
  const expected=original.slice();
  expected[2]={...old,id:choice.id,score:choice.score,candidates:[choice,...old.candidates.filter(c=>c!==choice)]};
  assert.deepEqual(auto.lines[0].tokens,expected);
  assert.deepEqual(Buffer.from(image.data),bytes);
  const inverse={...image,data:image.data.map((v,i)=>i%4===3?v:255-v)};
  const opaque=masks.map((m,i)=>({...m,id:'opaque-'+i}));
  const other=await OCR.recognize(inverse,opaque);
  assert.deepEqual(other.lines[0].tokens.map(t=>[t.id,t.certain]),opaque.slice(0,12).map(m=>[m.id,false]));
  // Too few neighbours or a tied match after alignment must leave the
  // original ranking intact.
  const twins=[...masks,{...masks[2],id:'twin'}];
  for(const [sample,pool] of [[shifted(3),masks],[image,twins]]){
   const result=await OCR.recognize(sample,pool);
   const native=await OCR.recognize(sample,pool,{threshold:result.threshold,polarity:result.polarity});
   assert.equal(result.lines[0].tokens[2].id,old.id);
   assert.deepEqual(result.lines[0].tokens,native.lines[0].tokens);
  }
 }
 // Preserve a genuinely too-wide fragment as unknown instead of throwing
 // away the entire line or inventing a label from an English word.
 const width=100,height=10,image={width,height,data:new Uint8Array(width*height*4)};image.data.fill(255);
 for(let y=2;y<8;y++)for(let x=5;x<95;x++)for(let c=0;c<3;c++)image.data[(y*width+x)*4+c]=0;
 const r=await OCR.recognize(image,masks);assert.equal(r.lines.length,1);assert.equal(r.lines[0].tokens.length,1);assert.equal(r.lines[0].tokens[0].id,null);assert.equal(r.lines[0].tokens[0].certain,false);assert.equal(r.lines[0].tokens[0].box.width,90);
 console.log('PASS OCR rows: 58 isolated glyphs at native/64/40px, detached ligatures, one-/two-pixel line gaps, wide unknown fallback.');
})().catch(e=>{console.error(e);process.exitCode=1;});
