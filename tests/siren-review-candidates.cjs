/* Weak synthetic ink may yield a review slot, never a confirmed guess. */
const assert=require('node:assert/strict'),E=require('../src/siren-recognition.js'),C=require('../src/siren-core.js'),F=require('./siren-fixture.cjs'),PNG=require('./png.cjs');
const decode=a=>({...a,...PNG(Buffer.from(a.src.split(',')[1],'base64'))}),templates={base:decode(F.assets.base),letters:Object.fromEntries(Object.entries(F.assets.letters).map(([k,a])=>[k,decode(a)])),path:F.path},engine=E.create(templates),width=360,height=360;
function sample(a,x,y){if(x<0||y<0||x>a.width-1||y>a.height-1)return 0;const ix=x|0,iy=y|0,dx=x-ix,dy=y-iy,j=iy*a.width+ix,xx=ix<a.width-1?1:0,yy=iy<a.height-1?a.width:0;return (a.data[j*4+3]*(1-dx)*(1-dy)+a.data[(j+xx)*4+3]*dx*(1-dy)+a.data[(j+yy)*4+3]*(1-dx)*dy+a.data[(j+xx+yy)*4+3]*dx*dy)/255;}
function draw(ink,a,p,opacity=1){const rad=p.rotation*Math.PI/180,c=Math.cos(rad),s=Math.sin(rad),scale=a.width/p.size;for(let y=0;y<height;y++)for(let x=0;x<width;x++){const dx=x-p.x,dy=y-p.y,v=sample(a,(dx*c+dy*s)*scale+a.width*a.pivotX,(-dx*s+dy*c)*scale+a.height*a.pivotY)*opacity;ink[y*width+x]=Math.max(ink[y*width+x],v);}}
const g=C.fromText('N').groups[0];F.geometry.arrange(g);const scale=.6,base={cx:g.cx*scale,cy:g.cy*scale,size:g.baseSize*scale,rotation:g.baseRotation};
for(const opacity of [1,.9,.5]){const ink=new Float32Array(width*height);draw(ink,templates.base,{x:base.cx,y:base.cy,size:base.size,rotation:base.rotation});for(const i of g.items)draw(ink,templates.letters[i.letter],{x:i.x*scale,y:i.y*scale,size:i.size*scale,rotation:C.rotationFor(g,i)},opacity);const before=ink.slice(),r=engine.fitGroup({width,height,ink},base);assert.deepEqual(ink,before);
 if(opacity===.5){assert.equal(r.items.length,0,'Very weak ink is not enough to create a slot');continue;}
 assert.equal(r.items.length,1,'Retain exactly one pixel-supported source location');
 const item=r.items[0];assert.equal(item.candidates[0].letter,'N');assert(item.candidates.length<=3);
 assert(E.createRecognitionBoundary(templates.base,templates.path)(r.base,item));
 if(opacity===1){assert.equal(item.letter,'N');assert(item.score>=.86);assert(item.uniqueSupport>=.78);}
 else {assert.equal(item.letter,null,'Weak retained candidates must remain unresolved');assert(item.score>=.78&&item.score<.86);assert(item.uniqueSupport>=.70);}
}

// Keep the base and pose identical while varying the evidence for one glyph.
// Black ink with alpha and its opaque gray equivalent must agree on white.
{
 const i=g.items[0],pose={x:i.x*scale,y:i.y*scale,size:i.size*scale,rotation:C.rotationFor(g,i)};
 const layer=(asset,p)=>{const ink=new Float32Array(width*height);draw(ink,asset,p);return ink;};
 const spiral=layer(templates.base,{x:base.cx,y:base.cy,size:base.size,rotation:base.rotation});
 const d=layer(templates.letters.D,pose),w=layer(templates.letters.W,pose);
 function pixels(signal){
  const alpha=new Uint8Array(width*height*4),gray=new Uint8Array(alpha.length);
  for(let j=0;j<spiral.length;j++){
   const k=Math.round(255*signal(j));
   alpha[4*j+3]=k;
   gray[4*j]=gray[4*j+1]=gray[4*j+2]=255-k;gray[4*j+3]=255;
  }
  const bitmap=engine.binarize({width,height,data:alpha});
  assert.deepEqual(bitmap,engine.binarize({width,height,data:gray}));
  return bitmap;
 }
 function slot(bitmap,expected='D',model=engine){
  const {items}=model.fitGroup(bitmap,base);
  assert.equal(items.length,1);
  const item=items[0];
  assert(Math.hypot(item.x-pose.x,item.y-pose.y)<2);
  assert.equal(item.candidates[0].letter,expected);
  return item;
 }
 const full=j=>Math.max(spiral[j],d[j]),faded=k=>pixels(j=>Math.max(spiral[j],d[j]*k/255));
 assert.equal(engine.fitGroup(pixels(()=>0)).base,null,'Transparent black has no visible ink');
 assert.equal(engine.fitGroup(faded(0),base).items.length,0);
 const line=pixels(j=>Math.max(spiral[j],Math.abs(j%width-pose.x)<2&&Math.abs(Math.floor(j/width)-pose.y)<pose.size*.3?1:0));
 assert.equal(engine.fitGroup(line,base).items.length,0,'A single stroke should not create a review slot');
 assert.equal(engine.fitGroup(faded(107),base).items.length,0);
 assert.equal(slot(pixels(j=>full(j)*107/255)).letter,'D','Uniform fading preserves relative contrast');
 const weak=slot(faded(217));
 assert.equal(weak.letter,null);assert(weak.score>=.78&&weak.score<.86);
 const cut=slot(pixels(j=>Math.abs(j%width-pose.x)<pose.size*.06?0:full(j)));
 assert.equal(cut.letter,null,'An occluded glyph should remain available for review');
 assert.equal(slot(pixels(j=>Math.max(spiral[j],w[j])),'W').letter,'W');
 const common=pixels(j=>Math.max(spiral[j],Math.min(d[j],w[j])));
 assert.equal(engine.fitGroup(common,base).items.length,0,'Shared contours alone cannot supply a glyph');
 // A smooth low-contrast patch on the base has no letter strokes.
 // A real glyph on the same dim field must still be confirmable.
 const field=(mask,glare)=>pixels(j=>{
  const x=(j%width-pose.x)/base.size,y=(Math.floor(j/width)-pose.y)/base.size;
  const bg=58+glare*Math.exp(-.5*((x/.16)**2+(y/.17)**2));
  return (bg+(108-bg)*mask(j))/255;
 });
 const patch=engine.fitGroup(field(j=>spiral[j],63));
 assert(patch.base&&patch.items.length>0,'Retain the detected base and review locations');
 assert(patch.items.every(i=>i.letter===null&&i.candidates.length>0),'Broad glare alone cannot confirm a glyph');
 assert.equal(engine.fitGroup(field(full,0)).items[0].letter,'D');
 // Thin dropouts add isolated edges to a broad patch. They should
 // neither confirm a phantom nor hide a real glyph beside the patch.
 const opposite={...pose,x:2*base.cx-pose.x,y:2*base.cy-pose.y,rotation:pose.rotation-180};
 const otherD=layer(templates.letters.D,opposite);
 const striped=withGlyph=>pixels(j=>{
  const dx=j%width-pose.x,dy=Math.floor(j/width)-pose.y;
  if(Math.floor(dx)%24===0)return 58/255;
  const bg=58+63*Math.exp(-.5*((dx/(base.size*.16))**2+(dy/(base.size*.17))**2));
  const v=bg+(108-bg)*spiral[j];
  return (withGlyph?v+(255-v)*otherD[j]:v)/255;
 });
 const empty=engine.fitGroup(striped(false));
 assert(empty.base&&empty.items.length>0);
 assert(empty.items.every(i=>i.letter===null&&i.candidates.length>0),'Isolated edges on glare must stay unresolved');
 const confirmed=engine.fitGroup(striped(true)).items.filter(i=>i.letter);
 assert.deepEqual(confirmed.map(i=>i.letter),['D']);
 assert(Math.hypot(confirmed[0].x-opposite.x,confirmed[0].y-opposite.y)<2);
 const clean=pixels(full);
 assert.equal(slot(clean).letter,'D');
 const single=slot(clean,'D',E.create({...templates,letters:{D:templates.letters.D}}));
 assert(single.score>=.86);assert.equal(single.candidates.length,1);
 assert.equal(single.margin,0);assert.equal(single.letter,null);
}

console.log('PASS Siren review candidates: strong glyph confirmed, weaker pixel-supported slot retained unresolved, insufficient ink rejected, no duplicates or source mutations.');
