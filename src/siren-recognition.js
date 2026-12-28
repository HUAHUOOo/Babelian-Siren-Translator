/* Pure pixel Siren fitting. No dictionaries, language models, or hardcoded glyph regions. */
(function(root,factory){const api=factory();api.workerSource=()=> '('+factory.toString()+')()';if(typeof module==='object'&&module.exports)module.exports=api;else root.SirenRecognition=api;})(globalThis,function(){
 'use strict';
 const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
 const normalize=a=>((a+180)%360+360)%360-180;
 const rad=a=>a*Math.PI/180;
 // A locator belongs to the outer turn at its bearing, not to a bounding
 // circle. Keep the reference spiral open: never join its two endpoints.
 function createLocatorOuter(base,path){
  if(!path?.points?.length)throw Error('缺少大螺旋参考路径。');
  const points=path.points.map(([x,y])=>[x-base.width*(base.pivotX??.5),y-base.height*(base.pivotY??.5)]);
  // Index segments into angular bins so ray queries inspect only relevant turns
  // while keeping exact ray-segment intersection arithmetic.
  const BINS=360,TAU=Math.PI*2,bins=Array.from({length:BINS},()=>[]),special=[];
  for(let i=1;i<points.length;i++){
   const [ax,ay]=points[i-1],[bx,by]=points[i];
   if(Math.hypot(ax,ay)<1e-5||Math.hypot(bx,by)<1e-5){special.push(i);continue;}
   const a1=Math.atan2(ay,ax),a2=Math.atan2(by,bx);
   let d=a2-a1;if(d>Math.PI)d-=TAU;else if(d<=-Math.PI)d+=TAU;
   if(Math.abs(d)>2.5){special.push(i);continue;}
   const lo=Math.min(a1,a1+d),hi=Math.max(a1,a1+d);
   const b0=Math.floor((lo+Math.PI)/TAU*BINS)-1,b1=Math.floor((hi+Math.PI)/TAU*BINS)+1;
   for(let b=b0;b<=b1;b++)bins[((b%BINS)+BINS)%BINS].push(i);
  }
  const test=(list,ux,uy,outer)=>{
   for(let k=0;k<list.length;k++){
    const i=list[k],[ax,ay]=points[i-1],[bx,by]=points[i],vx=bx-ax,vy=by-ay,den=ux*vy-uy*vx;
    if(Math.abs(den)<1e-10){
     if(Math.abs(ax*uy-ay*ux)<1e-8)outer=Math.max(outer,ax*ux+ay*uy,bx*ux+by*uy);
     continue;
    }
    const t=(ax*uy-ay*ux)/den,hit=(ax*vy-ay*vx)/den;
    if(t>=-1e-9&&t<=1+1e-9&&hit>=0)outer=Math.max(outer,hit);
   }
   return outer;
  };
  return (pose,locator)=>{
   const size=pose.baseSize??pose.size,angle=rad(pose.baseRotation??pose.rotation??0),scale=base.width/size;
   const dx=locator.x-pose.cx,dy=locator.y-pose.cy,c=Math.cos(angle),s=Math.sin(angle);
   const x=(dx*c+dy*s)*scale,y=(-dx*s+dy*c)*scale,r=Math.hypot(x,y);
   if(!Number.isFinite(r)||!(size>0))return null;
   if(r<1e-8)return {r,outer:Infinity};
   const ux=x/r,uy=y/r;
   let bin=Math.floor((Math.atan2(uy,ux)+Math.PI)/TAU*BINS);if(bin<0)bin=0;else if(bin>=BINS)bin=BINS-1;
   let outer=test(bins[bin],ux,uy,-Infinity);
   if(special.length)outer=test(special,ux,uy,outer);
   return {r,outer};
  };
 }
 function createLocatorBoundary(base,path,marginRatio=0){
  if(!path?.points?.length)throw Error('缺少大螺旋参考路径。');
  if(!Number.isFinite(marginRatio)||marginRatio<0)throw Error('无效的边界余量。');
  const measure=createLocatorOuter(base,path),margin=base.width*marginRatio+1e-7;
  return (pose,locator)=>{const m=measure(pose,locator);return !!m&&m.r<=m.outer+margin;};
 }
 // Fitted centres near the outer stroke may sit just beyond its reference
 // centreline. Allow 2.5% of base width radially; all pixel evidence and
 // confidence checks still apply. Never admit a locator beyond this band.
 function createRecognitionBoundary(base,path){return createLocatorBoundary(base,path,.025);}
 function binarize(image){
  const {width,height,data}=image;if(!width||!height||!data||data.length<width*height*4)throw Error('Invalid ImageData');
  const hist=new Uint32Array(256),lum=new Uint8Array(width*height);
  for(let i=0;i<lum.length;i++){
   const alpha=data[i*4+3]/255,v=Math.round((.2126*data[i*4]+.7152*data[i*4+1]+.0722*data[i*4+2])*alpha+255*(1-alpha));lum[i]=v;hist[v]++;
  }
  // A single foreground tone can outvote every separate bin of a textured
  // background. Estimate background from the border median, not the global mode.
  const edgeHist=new Uint32Array(256),border=Math.min(3,Math.max(1,Math.floor(Math.min(width,height)/4)));let edgeCount=0;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(x<border||y<border||x>=width-border||y>=height-border){edgeHist[lum[y*width+x]]++;edgeCount++;}
  let background=0,edgeSum=0;for(let n=0;n<256;n++){edgeSum+=edgeHist[n];if(edgeSum>=edgeCount/2){background=n;break;}}
  // Polarity follows the observed background rather than a presumed text colour.
  const light=background<128,quantile=Math.max(3,lum.length*.002);let tail=light?255:0,n=0;
  if(light){for(let v=255;v>=0;v--){n+=hist[v];if(n>=quantile){tail=v;break;}}}
  else {for(let v=0;v<256;v++){n+=hist[v];if(n>=quantile){tail=v;break;}}}
  const contrast=Math.abs(tail-background);
  const ink=new Float32Array(lum.length);
  if(contrast<25)return {width,height,ink,background,polarity:light?'light':'dark'};
  // A high peak contrast does not imply crisp strokes: resized screenshots
  // can have mostly grey letter ink beside a bright, thick base. Detect a
  // majority of intermediate foreground tones, excluding the background.
  // Keep the established linear path for sharp high-contrast screenshots.
  let foreground=0,soft=0;
  if(contrast>=220)for(let v=0;v<256;v++){
   const signal=clamp((light?v-background:background-v)/contrast,0,1);
   if(signal>.1){foreground+=hist[v];if(signal<.9)soft+=hist[v];}
  }
  const softEdges=foreground>0&&soft>foreground*.5;
  // Separate luminance populations for low-contrast photos or soft strokes,
  // keeping an antialiased edge rather than lowering recognition thresholds.
  if(contrast<220||softEdges){
   const signalHist=light?hist:Uint32Array.from(hist).reverse();let total=0;
   for(let i=0;i<256;i++)total+=signalHist[i]*i;
   let weight=0,partial=0,best=-1,low=0,high=0;
   for(let i=0;i<255;i++){
    weight+=signalHist[i];partial+=signalHist[i]*i;if(!weight||weight===lum.length)continue;
    const meanA=partial/weight,meanB=(total-partial)/(lum.length-weight),score=weight*(lum.length-weight)*(meanA-meanB)**2;
    if(score>best+Math.max(1,Math.abs(best))*1e-12){best=score;low=high=i;}
    else if(Math.abs(score-best)<=Math.max(1,Math.abs(best))*1e-12)high=i;
   }
   const threshold=(low+high+1)/2,lo=threshold*.7,range=Math.max(1,threshold*.6);
   for(let i=0;i<ink.length;i++)ink[i]=clamp(((light?lum[i]:255-lum[i])-lo)/range,0,1);
   return {width,height,ink,background,polarity:light?'light':'dark',threshold,photometric:'otsu-soft',softEdgeNormalized:softEdges};
  }
  for(let i=0;i<ink.length;i++)ink[i]=clamp((light?lum[i]-background:background-lum[i])/contrast,0,1);
  return {width,height,ink,background,polarity:light?'light':'dark'};
 }
 function sample(bitmap,x,y){
  const {width:w,height:h,ink:a}=bitmap;if(x<0||y<0||x>w-1||y>h-1)return 0;
  const ix=x|0,iy=y|0,dx=x-ix,dy=y-iy,j=iy*w+ix,xx=ix<w-1?1:0,yy=iy<h-1?w:0;
  return a[j]*(1-dx)*(1-dy)+a[j+xx]*dx*(1-dy)+a[j+yy]*(1-dx)*dy+a[j+xx+yy]*dx*dy;
 }
 function scaled(bitmap,maxSide){
  const scale=Math.min(1,maxSide/Math.max(bitmap.width,bitmap.height));
  if(scale===1)return {...bitmap,scale:1};
  const w=Math.max(1,Math.round(bitmap.width*scale)),h=Math.max(1,Math.round(bitmap.height*scale)),ink=new Float32Array(w*h),sx=bitmap.width/w,sy=bitmap.height/h;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const px=(x+.5)*sx-.5,py=(y+.5)*sy-.5,d=.25*sx;
   ink[y*w+x]=(sample(bitmap,px-d,py-d)+sample(bitmap,px+d,py-d)+sample(bitmap,px-d,py+d)+sample(bitmap,px+d,py+d))/4;
  }
  return {width:w,height:h,ink,scale};
 }
 function dilate(bitmap,radius=1){
  const {width:w,height:h,ink:a}=bitmap,out=new Float32Array(a.length);
  if(radius===1){
   for(let y=0;y<h;y++){
    const row=y*w,up=y>0?row-w:-1,dn=y<h-1?row+w:-1;
    for(let x=0;x<w;x++){
     const i=row+x;let v=a[i];
     if(x>0&&a[i-1]>v)v=a[i-1];
     if(x+1<w&&a[i+1]>v)v=a[i+1];
     if(up>=0&&a[up+x]>v)v=a[up+x];
     if(dn>=0&&a[dn+x]>v)v=a[dn+x];
     out[i]=v;
    }
   }
   return {width:w,height:h,ink:out};
  }
  const limit=(radius+.4)**2;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   let v=0;for(let dy=-radius;dy<=radius;dy++)for(let dx=-radius;dx<=radius;dx++){
    if(dx*dx+dy*dy>limit)continue;
    const xx=x+dx,yy=y+dy;if(xx>=0&&xx<w&&yy>=0&&yy<h)v=Math.max(v,a[yy*w+xx]);
   }out[y*w+x]=v;
  }return {width:w,height:h,ink:out};
 }
 function inkBounds(bitmap){
  let x0=bitmap.width,y0=bitmap.height,x1=-1,y1=-1,count=0;
  for(let y=0;y<bitmap.height;y++)for(let x=0;x<bitmap.width;x++)if(bitmap.ink[y*bitmap.width+x]>.45){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);count++;}
  return count?{x:x0,y:y0,width:x1-x0+1,height:y1-y0+1,count}:null;
 }
 function separatedRegions(bitmap){
  const probe=scaled(bitmap,Math.min(1600,Math.max(768,768*Math.sqrt(bitmap.width/bitmap.height)))),w=probe.width,h=probe.height;
  const seen=new Uint8Array(w*h),queue=new Uint32Array(w*h),boxes=[];
  for(let start=0;start<seen.length;start++){
   if(seen[start]||probe.ink[start]<.45)continue;
   let head=0,tail=1,x0=w,y0=h,x1=0,y1=0;queue[0]=start;seen[start]=1;
   while(head<tail){
    const i=queue[head++],x=i%w,y=(i/w)|0;x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
     const xx=x+dx,yy=y+dy,j=yy*w+xx;
     if(xx<0||xx>=w||yy<0||yy>=h||seen[j]||probe.ink[j]<.45)continue;seen[j]=1;queue[tail++]=j;
    }
   }
   if(tail>=50&&x1-x0>=24&&y1-y0>=24)boxes.push({x:x0,y:y0,width:x1-x0+1,height:y1-y0+1,count:tail});
  }
  const largest=Math.max(0,...boxes.map(b=>b.count));
  return boxes.filter(b=>b.count>=largest*.02&&b.width/b.height>.30&&b.width/b.height<3.5).map(b=>{
   const pad=Math.max(b.width,b.height)*.10,x=Math.max(0,Math.floor((b.x-pad)/probe.scale)),y=Math.max(0,Math.floor((b.y-pad)/probe.scale));
   return {x,y,component:b,width:Math.min(bitmap.width-x,Math.ceil((b.x+b.width+pad)/probe.scale)-x),height:Math.min(bitmap.height-y,Math.ceil((b.y+b.height+pad)/probe.scale)-y)};
  });
 }
 // A narrow seam can split the turns of one spiral into several components.
 // Pair opposing ends in the component map. Retry each disjoint area once
 // on the original pixels, without bridging the seam or replacing any hit.
 function seamCrops(missed,found){
  const pairs=[];
  const faces=(gap,span,p,q)=>gap>=1&&gap<=3&&Math.min(p,q)>.25*span;
  for(const a of missed)for(const b of missed){
   const u=a.component,v=b.component,dx=v.x-u.x-u.width,dy=v.y-u.y-u.height;
   const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);
   const width=Math.max(a.x+a.width,b.x+b.width)-x,height=Math.max(a.y+a.height,b.y+b.height)-y;
   if(Math.min(width,height)<.75*Math.max(width,height))continue;
   const horizontal=faces(dy,height,a.height,b.height)&&a.width+b.width-width>.5*width;
   const vertical=faces(dx,width,a.width,b.width)&&a.height+b.height-height>.5*height;
   if(!horizontal&&!vertical)continue;
   if(!found.some(p=>p.cx>=x&&p.cx<x+width&&p.cy>=y&&p.cy<y+height))pairs.push({x,y,width,height});
  }
  const crops=[];
  for(const a of pairs.sort((a,b)=>b.width*b.height-a.width*a.height)){
   if(!crops.some(b=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height))crops.push(a);
  }
  return crops;
 }
 function cropBitmap(bitmap,box){
  const ink=new Float32Array(box.width*box.height);
  for(let y=0;y<box.height;y++)ink.set(bitmap.ink.subarray((box.y+y)*bitmap.width+box.x,(box.y+y)*bitmap.width+box.x+box.width),y*box.width);
  return {width:box.width,height:box.height,ink};
 }
 function asset(a,withNegative=false){
  const pixels=a.data||a.pixels;let alpha=a.alpha;const providedAlpha=alpha;
  if(!alpha){if(!pixels||pixels.length<a.width*a.height*4)throw Error('Asset pixels missing');alpha=Float32Array.from({length:a.width*a.height},(_,i)=>pixels[i*4+3]/255);}
  else if(alpha.some(v=>v>1)){
   // Each new worker expands the page's byte masks. Write directly into
   // the private Float32 snapshot without materializing an iterator array.
   if(alpha instanceof Uint8Array&&alpha[Symbol.iterator]===Uint8Array.prototype[Symbol.iterator]){
    const ink=new Float32Array(alpha.length);
    for(let i=0;i<ink.length;i++)ink[i]=alpha[i]/255;
    alpha=ink;
   }else alpha=Float32Array.from(alpha,v=>v/255);
  }
  const out={width:a.width,height:a.height,ink:alpha,pivotX:a.pivotX??.5,pivotY:a.pivotY??.5},all=[],negative=[];
  let left=a.width,right=0,top=a.height,bottom=0;
  for(let y=0;y<a.height;y++)for(let x=0;x<a.width;x++)if(alpha[y*a.width+x]>.7){all.push(y*a.width+x);left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}
  if(withNegative)for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++)if(alpha[y*a.width+x]<.1)negative.push(y*a.width+x);
  if(all.length<10)throw Error('Asset contains too little ink');
  const pointsFrom=(indices,limit)=>{const n=Math.min(limit,indices.length),p=new Float32Array(n*2);for(let i=0;i<n;i++){const q=indices[Math.floor((i+.5)*indices.length/n)];p[i*2]=(q%a.width)/a.width-out.pivotX;p[i*2+1]=Math.floor(q/a.width)/a.width-a.height/a.width*out.pivotY;}return p;};
  const pointCache=new Map(),negativeCache=new Map();
  const cached=(indices,limit,cache)=>{if(!cache.has(limit))cache.set(limit,pointsFrom(indices,limit));return cache.get(limit);};
  out.points=limit=>cached(all,limit,pointCache);
  out.negativePoints=limit=>cached(negative,limit,negativeCache);
  // Visit the same samples across scanlines before each bound checkpoint.
  function probeStride(n){
   const gcd=(a,b)=>b?gcd(b,a%b):a;
   const target=Math.max(1,Math.round(n*.61803398875));
   for(let d=0;;d++){
    if(target-d>=1&&gcd(target-d,n)===1)return target-d;
    if(gcd(target+d,n)===1)return target+d;
   }
  }
  function probes(points){
   const cache=new Map();
   return limit=>{
    if(cache.has(limit))return cache.get(limit);
    const source=points(limit),n=source.length/2,out=new Float32Array(source.length);
    const stride=probeStride(n);
    for(let i=0,j=0;i<n;i++,j=(j+stride)%n){out[2*i]=source[2*j];out[2*i+1]=source[2*j+1];}
    cache.set(limit,out);return out;
   };
  }
  out.probePoints=probes(out.points);
  out.probeNegativePoints=probes(out.negativePoints);
  function probeData(points){
   const cache=new Map();
   return limit=>{
    if(!cache.has(limit)){
     const pts=points(limit),count=pts.length/2,px=new Float32Array(count),py=new Float32Array(count);
     let maxR=0;
     for(let i=0;i<count;i++){
      px[i]=pts[i*2];py[i]=pts[i*2+1];maxR=Math.max(maxR,Math.hypot(px[i],py[i]));
     }
     cache.set(limit,{pts,px,py,count,maxR});
    }
    return cache.get(limit);
   };
  }
  out.probeData=probeData(out.probePoints);
  out.probeNegativeData=probeData(out.probeNegativePoints);
  // Bound only private, immutable alpha snapshots. Borrowed mutable alpha
  // keeps the original rectangle so an external pixel edit cannot stale a box.
  if(alpha!==providedAlpha){
   let x0=a.width,y0=a.height,x1=-1,y1=-1,valid=true;
   // A nonzero texel can contribute to four bilinear cells. Only skip
   // cells with four exact zeros, never threshold the input alpha.
   const cells=new Uint32Array(Math.ceil(a.width*a.height/32));
   function mark(j){cells[j>>>5]|=1<<(j&31);}
   for(let y=0;y<a.height;y++)for(let x=0;x<a.width;x++){
    const j=y*a.width+x,v=alpha[j];
    if(!Number.isFinite(v)||v<0||v>1||Object.is(v,-0))valid=false;
    if(v!==0){
     x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
     mark(j);if(x)mark(j-1);
     if(y){mark(j-a.width);if(x)mark(j-a.width-1);}
    }
   }
   if(valid&&x1>=x0){out.inkBox={x0:x0-1,y0:y0-1,x1:x1+1,y1:y1+1};out.cells=cells;}
  }
  return out;
 }
 function rasterBounds(template,fit,bitmap,c,s,scale){
  const reach=fit.size*.8,original={x0:Math.max(0,Math.floor(fit.cx-reach)),x1:Math.min(bitmap.width-1,Math.ceil(fit.cx+reach)),y0:Math.max(0,Math.floor(fit.cy-reach)),y1:Math.min(bitmap.height-1,Math.ceil(fit.cy+reach))},b=template.inkBox;
  if(!b||![fit.cx,fit.cy,fit.size,template.pivotX,template.pivotY].every(v=>Number.isFinite(v)&&Math.abs(v)<=1000000)||!Number.isFinite(c)||!Number.isFinite(s)||!Number.isFinite(scale)||fit.size<=0||scale<1e-6||scale>1e6)return original;
  // inkBox includes one bilinear neighbour; two destination pixels cover
  // rounding. Intersect with the old rectangle, never extend its coverage.
  let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
  for(const x of [b.x0,b.x1])for(const y of [b.y0,b.y1]){const dx=x-template.width*template.pivotX,dy=y-template.height*template.pivotY,px=fit.cx+(dx*c-dy*s)/scale,py=fit.cy+(dx*s+dy*c)/scale;x0=Math.min(x0,px);x1=Math.max(x1,px);y0=Math.min(y0,py);y1=Math.max(y1,py);}
  return {x0:Math.max(original.x0,Math.floor(x0)-2),x1:Math.min(original.x1,Math.ceil(x1)+2),y0:Math.max(original.y0,Math.floor(y0)-2),y1:Math.min(original.y1,Math.ceil(y1)+2),cells:template.cells};
 }
 // Match a Float32 mask write before any coverage or independent-ink test.
 function maskSampler(template,fit,bitmap){
  const c=Math.cos(rad(fit.rotation)),s=Math.sin(rad(fit.rotation)),scale=template.width/fit.size;
  const px=template.width*template.pivotX,py=template.height*template.pivotY;
  const {x0,x1,y0,y1}=rasterBounds(template,fit,bitmap,c,s,scale);
  function at(x,y){
   const dx=x-fit.cx,dy=y-fit.cy;
   return Math.fround(sample(template,(dx*c+dy*s)*scale+px,(-dx*s+dy*c)*scale+py));
  }
  return {x0,x1,y0,y1,at};
 }
 function placedMask(template,fit,bitmap){
  const w=bitmap.width,h=bitmap.height,ink=new Float32Array(w*h);
  const {x0,x1,y0,y1,at}=maskSampler(template,fit,bitmap);
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)ink[y*w+x]=at(x,y);
  return {width:w,height:h,ink};
 }
 function support(bitmap,pts,fit,baseMask=null,negativePts=null,minimum=null,c=Math.cos(rad(fit.rotation))*fit.size,s=Math.sin(rad(fit.rotation))*fit.size){
  const w=bitmap.width,h=bitmap.height,a=bitmap.ink,b=baseMask?.ink;
  const count=pts.length/2;let sum=0,unique=0,un=0,visible=0;
  for(let i=0;i<pts.length;i+=2){
   const x=Math.round(fit.cx+pts[i]*c-pts[i+1]*s),y=Math.round(fit.cy+pts[i]*s+pts[i+1]*c);
   if(x<0||x>=w||y<0||y>=h)continue;
   const j=y*w+x,v=a[j];visible++;sum+=v;
   if(!b||b[j]<.25){unique+=v;un++;}
   // Coarse letters only, with ink proven in [0,1]. Give every remaining
   // sample perfect independent ink: if even that upper bound cannot pass
   // the existing gates, stop. Survivors retain the original arithmetic.
   if(minimum!==null&&(i+2)%32===0){
    const remaining=count-(i+2)/2,maxUnique=un+remaining;
    const fullMax=(sum+remaining)/count,uniqueMax=maxUnique?(unique+remaining)/maxUnique:0;
    const upper=b?(fullMax*.25+uniqueMax*.75)*Math.min(1,maxUnique/count/.40):fullMax;
    if(upper<minimum-1e-12||maxUnique/count<.35-1e-12||(visible+remaining)/count<.95-1e-12)return null;
   }
  }
  const full=sum/count,uniqueFraction=un/count,uniqueScore=un?unique/un:0;
  let score=baseMask?(full*.25+uniqueScore*.75)*Math.min(1,uniqueFraction/.40):full,negativeInk=0;
  if(negativePts?.length&&full>.5){
   for(let i=0;i<negativePts.length;i+=2){const x=Math.round(fit.cx+negativePts[i]*c-negativePts[i+1]*s),y=Math.round(fit.cy+negativePts[i]*s+negativePts[i+1]*c);if(x>=0&&x<w&&y>=0&&y<h)negativeInk+=a[y*w+x];}
   negativeInk/=negativePts.length/2;score-=Math.max(0,negativeInk-.38)*.85;
  }
  return {score,support:full,uniqueSupport:uniqueScore,uniqueFraction,visible:visible/count,negativeInk};
 }
 // Exact coarse branch-and-bound. minimum may rise only after insertTop's
 // existing list is full: a candidate at or below it cannot alter that list.
 function seedSupport(bitmap,pts,cx,cy,size,baseMask,basis,minimum){
  const c=basis.c*size,s=basis.s*size,w=bitmap.width,h=bitmap.height,a=bitmap.ink,b=baseMask.ink,count=pts.length/2;
  let sum=0,unique=0,un=0,visible=0;
  for(let i=0;i<pts.length;i+=2){
   const x=Math.round(cx+pts[i]*c-pts[i+1]*s),y=Math.round(cy+pts[i]*s+pts[i+1]*c);
   if(x<0||x>=w||y<0||y>=h)continue;
   const j=y*w+x,v=a[j];visible++;sum+=v;if(b[j]<.25){unique+=v;un++;}
   if((i+2)%32===0){const remaining=count-(i+2)/2,maxUnique=un+remaining,fullMax=(sum+remaining)/count,uniqueMax=maxUnique?(unique+remaining)/maxUnique:0,upper=(fullMax*.25+uniqueMax*.75)*Math.min(1,maxUnique/count/.40);
    if(upper<minimum-1e-12||maxUnique/count<.35-1e-12||(visible+remaining)/count<.95-1e-12)return null;}
  }
  const full=sum/count,uniqueFraction=un/count,uniqueScore=un?unique/un:0;
  if(!(uniqueFraction>.35&&visible/count>.95))return null;
  const score=(full*.25+uniqueScore*.75)*Math.min(1,uniqueFraction/.40);if(!(score>minimum))return null;
  return {score,support:full,uniqueSupport:uniqueScore,uniqueFraction,visible:visible/count,negativeInk:0};
 }
 // No base mask in this pass. Negative evidence only subtracts, so full
 // remaining ink is a conservative score bound until the exact penalty runs.
 function baseSeedSupport(bitmap,pts,negativePts,cx,cy,c,s,minimum){
  const a=bitmap.ink,w=bitmap.width,h=bitmap.height,count=pts.length/2;let sum=0,visible=0;
  for(let i=0;i<pts.length;i+=2){const x=Math.round(cx+pts[i]*c-pts[i+1]*s),y=Math.round(cy+pts[i]*s+pts[i+1]*c);if(x<0||x>=w||y<0||y>=h)continue;visible++;sum+=a[y*w+x];
   if((i+2)%32===0){const remaining=count-(i+2)/2;if((sum+remaining)/count<minimum-1e-12||(visible+remaining)/count<.92-1e-12)return null;}}
  const full=sum/count;if(!(full>minimum&&visible/count>.92))return null;let score=full,negativeInk=0;
  if(negativePts?.length&&full>.5){for(let i=0;i<negativePts.length;i+=2){const x=Math.round(cx+negativePts[i]*c-negativePts[i+1]*s),y=Math.round(cy+negativePts[i]*s+negativePts[i+1]*c);if(x>=0&&x<w&&y>=0&&y<h)negativeInk+=a[y*w+x];}negativeInk/=negativePts.length/2;score-=Math.max(0,negativeInk-.38)*.85;}
  if(!(score>minimum))return null;
  return {score,support:full,uniqueSupport:visible?sum/visible:0,uniqueFraction:visible/count,visible:visible/count,negativeInk};
 }
 function insertTop(list,entry,limit,distance,angleDistance=Infinity){
  if(list.length>=limit&&entry.score<=list[list.length-1].score)return;
  const hit=list.findIndex(v=>Math.hypot(v.cx-entry.cx,v.cy-entry.cy)<distance&&Math.abs(Math.log(v.size/entry.size))<.20&&Math.abs(normalize(v.rotation-entry.rotation))<angleDistance);
  if(hit>=0){if(list[hit].score>=entry.score)return;list.splice(hit,1);}
  list.push(entry);list.sort((a,b)=>b.score-a.score);if(list.length>limit)list.length=limit;
 }
 function probeFits(probe,cx,cy,size,w,h){
  const margin=probe.maxR*size+1;
  return Number.isFinite(margin)&&cx>=margin&&cx<=w-1-margin&&cy>=margin&&cy<=h-1-margin;
 }
 // This prefilter is only built for bounded coarse targets.
 function seedCeilings(bitmap,flags){
  const {ink}=bitmap;
  if(ink.length>131072)return null; // At most 512 KiB per coarse search.
  // Round bounded ink up to 32nds. At most 96 additions give each
  // 12-bit ink field <=3072 and the high byte <=96, without carries.
  const upper=new Uint32Array(ink.length);
  let total=0;
  for(let j=0;j<ink.length;j++){
   const v=Math.ceil(ink[j]*32);
   total+=v;
   upper[j]=flags[j]?v+(v<<12)+(1<<24):v;
  }
  // Dense fills leave too many survivors to justify a second pass.
  return total>ink.length*16?null:upper;
 }
 function fastLetterSeed(bitmap,probe,cx,cy,c,s,uFlag,minimum,size=Math.hypot(c,s),upper=null){
  const {count,px,py}=probe,{width:w,height:h}=bitmap;
  if(upper&&(count===64||count===96)&&size>0&&Number.isFinite(c+s)&&probeFits(probe,cx,cy,size,w,h)){
   // Use the same interior coordinates as supportLetterBound. Even with
   // perfect remaining samples, a losing ceiling cannot enter the list.
   let sum=0,i=0;
   for(let end=count===64?24:32;end<=count;end+=8){
    for(;i<end;i++){
     const x=Math.floor(cx+px[i]*c-py[i]*s+.5),y=Math.floor(cy+px[i]*s+py[i]*c+.5);
     sum+=upper[y*w+x];
    }
    const left=count-end,n=(sum>>>24)+left;
    if(n/count<.35-1e-12)return null;
    const full=((sum&4095)/32+left)/count,unique=(((sum>>>12)&4095)/32+left)/n;
    if((full*.25+unique*.75)*Math.min(1,n/count/.40)<minimum-1e-12)return null;
   }
  }
  // Always recompute survivors in the original order and precision.
  return supportLetterBound(bitmap,probe,cx,cy,c,s,size,uFlag,minimum,true);
 }
 function supportLetterBound(bitmap,probe,cx,cy,c,s,size,uFlag,minimum,seed=false){
  const {width:w,height:h,ink}=bitmap,{px,py,count}=probe,cutoff=minimum-1e-12;
  const inside=probeFits(probe,cx,cy,size,w,h),maxOob=seed?count-Math.ceil(count*.95-1e-12):Infinity;
  // probeFits leaves a full pixel of clearance. For these positive, in-range
  // coordinates floor(v + .5) rounds exactly like Math.round, including ties.
  // The same clearance holds for refined rivals. Keep Math.round on the
  // clipped path, including the double immediately below .5.
  const fast=inside&&size>0&&Number.isFinite(c+s)&&w<=0x7fffffff&&h<=0x7fffffff;
  let sum=0,unique=0,un=0,oob=0;
  for(let start=0;start<count;start+=8){
   const end=Math.min(start+8,count);
   if(fast){
    for(let i=start;i<end;i++){
     const u=cx+px[i]*c-py[i]*s,t=cy+px[i]*s+py[i]*c;
     const x=Math.floor(u+.5),y=Math.floor(t+.5);
     const j=y*w+x,v=ink[j],f=uFlag[j];sum+=v;unique+=v*f;un+=f;
    }
   }else{
    for(let i=start;i<end;i++){
     const x=Math.round(cx+px[i]*c-py[i]*s),y=Math.round(cy+px[i]*s+py[i]*c);
     if(!inside&&(x<0||x>=w||y<0||y>=h)){if(++oob>maxOob)return null;continue;}
     const j=y*w+x,v=ink[j],f=uFlag[j];sum+=v;unique+=v*f;un+=f;
    }
   }
   const remaining=count-end,maxUnique=un+remaining;
   if(seed&&maxUnique/count<.35-1e-12)return null;
   if(!seed||end>=16){
    const fullMax=(sum+remaining)/count,uniqueMax=maxUnique?(unique+remaining)/maxUnique:0;
    if((fullMax*.25+uniqueMax*.75)*Math.min(1,maxUnique/count/.40)<cutoff)return null;
   }
  }
  const full=sum/count,uniqueFraction=un/count,uniqueScore=un?unique/un:0,visible=(count-oob)/count;
  const score=(full*.25+uniqueScore*.75)*Math.min(1,uniqueFraction/.40);
  if(seed&&!(score>minimum&&uniqueFraction>.35&&visible>.95))return null;
  return {score,support:full,uniqueSupport:uniqueScore,uniqueFraction,visible,negativeInk:0};
 }
 function baseSeedGrid(bitmap,probe,b,step){
  const {width:w,height:h,ink}=bitmap,{count,px,py}=probe;
  // Bound scratch space to about 1 MiB for custom coarse sizes. This also
  // keeps every linear index and the clipped sentinel within signed int32.
  if(w+h>8192||!Number.isFinite(probe.maxR))return null;
  const maxOob=count-Math.ceil(count*.92-1e-12);
  const xs=new Int32Array((1+Math.floor(b.width/step))*count),ys=new Int32Array((1+Math.floor(b.height/step))*count);
  const col=new Int32Array(w+1),row=new Int32Array(h+1);
  // Round at the original centre (half-pixel ties depend on operation order).
  // Too many clipped samples on either axis rule out its entire column/row.
  function axis(offset,data,first,span,limit,stride,c,s){
   let k=0;
   for(let center=first;center<=first+span;center+=step){
    let clipped=0;
    offset[center]=k;
    for(let i=0;i<count;i++){
     const v=Math.round(center+px[i]*c+py[i]*s);
     if(v<0||v>=limit){
      data[k++]=-w*h;
      if(++clipped>maxOob){offset[center]=-1;break;}
     }else data[k++]=v*stride;
    }
   }
  }
  // Remote specks can stretch a sparse search box across most of the page.
  // Density only selects the optimisation. Include even the faintest ink of
  // the dilated target in the bound, independently of the box threshold.
  let colMax=null,rowMax=null;
  if(b.count*10<b.width*b.height){
   colMax=new Float64Array(w);rowMax=new Float64Array(h);
   for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const v=ink[y*w+x];
    if(v>colMax[x])colMax[x]=v;
    if(v>rowMax[y])rowMax[y]=v;
   }
   // A thin diagonal can still saturate every row or column.
   if(colMax.every(v=>v===1))colMax=null;
   if(rowMax.every(v=>v===1))rowMax=null;
  }
  // In probe order, each sample is at most the maximum on either axis.
  // A clipped sample is zero and the negative probes can only lower support.
  function prune(offset,data,first,span,stride,peaks,floor){
   for(let center=first;center<=first+span;center+=step){
    const start=offset[center];if(start<0)continue;
    let upper=0;
    for(let i=start;i<start+count;i++)if(data[i]>=0)upper+=peaks[data[i]/stride];
    if(upper/count<=floor)offset[center]=-1;
   }
  }
  function project(c,s,floor){
   axis(col,xs,b.x,b.width,w,1,c,-s);
   axis(row,ys,b.y,b.height,h,w,s,c);
   if(colMax)prune(col,xs,b.x,b.width,1,colMax,floor);
   if(rowMax)prune(row,ys,b.y,b.height,w,rowMax,floor);
  }
  // Either clipped axis makes j negative. Count the union only once.
  function score(negProbe,cx,cy,c,s,size,minimum){
   const x=col[cx],y=row[cy],cutoff=minimum-1e-12;
   if(x<0||y<0)return null;
   let sum=0,oob=0;
   for(let start=0;start<count;start+=8){
    const end=Math.min(count,start+8);
    for(let i=start;i<end;i++){
     const j=xs[x+i]+ys[y+i];
     if(j<0){if(++oob>maxOob)return null;continue;}
     sum+=ink[j];
    }
    if((sum+(count-end))/count<cutoff)return null;
   }
   return finishBase(bitmap,negProbe,cx,cy,c,s,size,minimum,true,count,sum,oob);
  }
  return {project,score,col,row};
 }
 function fastBaseSeed(bitmap,probe,negProbe,cx,cy,c,s,size,minimum){
  return supportBaseBound(bitmap,probe,negProbe,cx,cy,c,s,size,minimum,true);
 }
 function supportBaseBound(bitmap,probe,negProbe,cx,cy,c,s,size,minimum,seed=false){
  const {width:w,height:h,ink}=bitmap,{px,py,count}=probe,cutoff=minimum-1e-12;
  const inside=probeFits(probe,cx,cy,size,w,h),maxOob=seed?count-Math.ceil(count*.92-1e-12):Infinity;
  let sum=0,oob=0;
  for(let start=0;start<count;start+=8){
   const end=Math.min(start+8,count);
   if(inside){
    for(let i=start;i<end;i++){
     const x=Math.round(cx+px[i]*c-py[i]*s),y=Math.round(cy+px[i]*s+py[i]*c);
     sum+=ink[y*w+x];
    }
   }else{
    for(let i=start;i<end;i++){
     const x=Math.round(cx+px[i]*c-py[i]*s),y=Math.round(cy+px[i]*s+py[i]*c);
     if(x<0||x>=w||y<0||y>=h){if(++oob>maxOob)return null;continue;}
     sum+=ink[y*w+x];
    }
   }
   if((sum+(count-end))/count<cutoff)return null;
  }
  return finishBase(bitmap,negProbe,cx,cy,c,s,size,minimum,seed,count,sum,oob);
 }
 function finishBase(bitmap,negProbe,cx,cy,c,s,size,minimum,seed,count,sum,oob){
  const {width:w,height:h,ink}=bitmap,cutoff=minimum-1e-12;
  const visibleCount=count-oob,visible=visibleCount/count,full=sum/count;
  if(seed&&!(visible>.92&&full>minimum))return null;
  let score=full,negativeInk=0;
  if(negProbe?.count&&full>.5){
   const {px,py,count}=negProbe,inside=probeFits(negProbe,cx,cy,size,w,h);
   for(let start=0;start<count;start+=8){
    const end=Math.min(start+8,count);
    if(inside){
     for(let i=start;i<end;i++){
      const x=Math.round(cx+px[i]*c-py[i]*s),y=Math.round(cy+px[i]*s+py[i]*c);
      negativeInk+=ink[y*w+x];
     }
    }else{
     for(let i=start;i<end;i++){
      const x=Math.round(cx+px[i]*c-py[i]*s),y=Math.round(cy+px[i]*s+py[i]*c);
      if(x>=0&&x<w&&y>=0&&y<h)negativeInk+=ink[y*w+x];
     }
    }
    if(full-Math.max(0,negativeInk/count-.38)*.85<cutoff)return null;
   }
   negativeInk/=count;score-=Math.max(0,negativeInk-.38)*.85;
  }
  if(seed&&!(score>minimum))return null;
  return {score,support:full,uniqueSupport:visibleCount?sum/visibleCount:0,uniqueFraction:visible,visible,negativeInk};
 }
 function rasterBenefit(template,p,bitmap,other,indices=null,values=null){
  const {cx,cy}=p,{width:tw,height:th,ink}=template,{width:w,ink:observed}=bitmap;
  const c=Math.cos(rad(p.rotation)),s=Math.sin(rad(p.rotation)),scale=tw/p.size;
  const {x0,x1,y0,y1,cells}=rasterBounds(template,p,bitmap,c,s,scale);
  const px=tw*template.pivotX,py=th*template.pivotY;
  // The rotated ink box occupies only a span of each image row. Estimate
  // its ends, then prove each discarded prefix/suffix with the same inverse
  // transform as the sampler. Both coordinates are monotone along a row.
  const box=cells&&template.inkBox;
  const enterX=box&&(c>0?box.x0:box.x1),exitX=box&&(c>0?box.x1:box.x0);
  const enterY=box&&(s<0?box.y0:box.y1),exitY=box&&(s<0?box.y1:box.y0);
  let benefit=0;
  for(let y=y0;y<=y1;y++){
   const dy=y-cy,dys=dy*s,dyc=dy*c,row=y*w;
   let start=x0,end=x1;
   if(box&&c&&s){
    const lo=Math.floor(cx+Math.max(((enterX-px)/scale-dys)/c,(dyc-(enterY-py)/scale)/s));
    const hi=Math.ceil(cx+Math.min(((exitX-px)/scale-dys)/c,(dyc-(exitY-py)/scale)/s));
    if(lo>x0){
     const dx=Math.min(lo-1,x1)-cx,tx=(dx*c+dys)*scale+px,ty=(-dx*s+dyc)*scale+py;
     if((c>0?tx<enterX:tx>enterX)||(s<0?ty<enterY:ty>enterY))start=lo;
    }
    if(hi<x1){
     const dx=Math.max(hi+1,x0)-cx,tx=(dx*c+dys)*scale+px,ty=(-dx*s+dyc)*scale+py;
     if((c>0?tx>exitX:tx<exitX)||(s<0?ty>exitY:ty<exitY))end=hi;
    }
   }
   for(let x=start;x<=end;x++){
    const dx=x-cx,tx=(dx*c+dys)*scale+px,ty=(-dx*s+dyc)*scale+py;
    if(tx<0||ty<0||tx>tw-1||ty>th-1)continue;
    const ix=tx|0,iy=ty|0,j=iy*tw+ix;
    if(cells&&!(cells[j>>>5]&(1<<(j&31))))continue;
    const fx=tx-ix,fy=ty-iy,xx=ix<tw-1?1:0,yy=iy<th-1?tw:0;
    const v=ink[j]*(1-fx)*(1-fy)+ink[j+xx]*fx*(1-fy)+ink[j+yy]*(1-fx)*fy+ink[j+xx+yy]*fx*fy;
    if(v<=.005)continue;
    const at=row+x,before=other[at];
    // Preserve covered pixels in the returned mask for subsequent slots.
    if(indices){indices.push(at);values.push(v);}
    if(v<=before)continue;
    const target=observed[at];benefit+=(target-before)**2-(target-Math.max(before,v))**2;
   }
  }
  return benefit;
 }
 function create(assets){
  const baseTemplate=asset(assets.base,true),letters=Object.fromEntries(Object.entries(assets.letters).map(([k,v])=>[k,asset(v)]));
  const measureLocator=createLocatorOuter(assets.base,assets.path),bandMargin=assets.base.width*.025+1e-7;
  const containsLocator=(pose,locator)=>{const m=measureLocator(pose,locator);return !!m&&m.r<=m.outer+bandMargin;};
  const progress=(options,stage,value)=>options?.onProgress?.({stage,progress:value});
  const bounded=new WeakMap();
  function boundedInk(bitmap){
   if(!bounded.has(bitmap))bounded.set(bitmap,bitmap.ink.every(v=>Number.isFinite(v)&&v>=0&&v<=1));
   return bounded.get(bitmap);
  }
  // All production callers pass freshly rendered, read-only dilated masks.
  const flagsByMask=new WeakMap();
  function uniqueFlags(mask){
   if(!flagsByMask.has(mask))flagsByMask.set(mask,Uint8Array.from(mask.ink,v=>v<.25?1:0));
   return flagsByMask.get(mask);
  }
  function refine(bitmap,template,initial,baseMask,options={}){
   const probe=template.probeData(options.samples||240),negProbe=options.background?template.probeNegativeData(96):null;
   const bearing=options.bearingBase,prune=options.coarsePruning!==false&&boundedInk(bitmap)&&!(baseMask&&negProbe);
   const flags=prune&&baseMask?uniqueFlags(baseMask):null,steps=options.steps||[4,2,1,.5];
   let best={...initial};
   if(bearing)best.rotation=normalize(Math.atan2(best.cy-bearing.cy,best.cx-bearing.cx)*180/Math.PI-90+(best.delta??0));
   const measured=options.containsCenter&&!options.containsCenter(best)
    ?{score:-Infinity,support:0,uniqueSupport:0,uniqueFraction:0,visible:0,negativeInk:0}
    :support(bitmap,probe.pts,best,baseMask,negProbe?.pts);
   Object.assign(best,measured);
   // Bounded letter ink caps both coverage terms at one. An incumbent
   // already at the cap wins every tie, including across later steps.
   if(flags&&best.score===1)return best;
   for(let si=0;si<steps.length;si++){
    const step=steps[si],offsets=[-step,0,step],baseDelta=best.delta??0;
    const floor=si===steps.length-1?(options.lastStepFloor??-Infinity):-Infinity;
    let next=best;
    for(const dx of offsets)for(const dy of offsets){
     const cx=best.cx+dx,cy=best.cy+dy;
     if(options.containsCenter&&!options.containsCenter({cx,cy}))continue;
     const angle=bearing?Math.atan2(cy-bearing.cy,cx-bearing.cx)*180/Math.PI-90:0;
     // On a tie keep the old ds-then-da order, including a clamped -step
     // which now shares the zero-angle evaluation. Earlier centres win ties.
     let nextOrder=-1;
     for(let ai=0;ai<3;ai++){
      const da=offsets[ai],delta=bearing?clamp(baseDelta+da,-30,30):0;
      if(bearing&&da!==0&&delta===baseDelta)continue;
      const angleOrder=bearing&&da===0&&baseDelta===-30?0:ai;
      const rotation=normalize(bearing?angle+delta:best.rotation+da);
      const cos=Math.cos(rad(rotation)),sin=Math.sin(rad(rotation));
      for(let di=0;di<3;di++){
       const ds=offsets[di],size=best.size+ds;
       if(!dx&&!dy&&!ds&&!da||size<12||options.minSize&&size<options.minSize||options.maxSize&&size>options.maxSize)continue;
       const minimum=Math.max(next.score,floor),order=di*3+angleOrder;
       let res;
       if(!prune)res=support(bitmap,probe.pts,{cx,cy,size,rotation},baseMask,negProbe?.pts,null,cos*size,sin*size);
       else if(flags)res=supportLetterBound(bitmap,probe,cx,cy,cos*size,sin*size,size,flags,minimum);
       else res=supportBaseBound(bitmap,probe,negProbe,cx,cy,cos*size,sin*size,size,minimum);
       if(res&&(res.score>next.score||res.score===next.score&&order<nextOrder)){
        next={...best,cx,cy,size,rotation,...res};if(bearing)next.delta=delta;
        nextOrder=order;
       }
      }
     }
     // Finish this centre first: a later angle can still win a size tie.
     if(flags&&next.score===1)return next;
    }
    best=next;
   }return best;
  }
  function detectGroups(bitmap,options={}){
   const bound=inkBounds(bitmap);if(!bound||bound.count<80)return [];
   // A connected strip cannot be reduced to a 192px thumbnail: each spiral
   // becomes smaller than the search floor. Use overlapping windows determined
   // by image geometry, never by a presumed number of groups or known text.
   if(!options.noSplit&&Math.max(bitmap.width,bitmap.height)>Math.min(bitmap.width,bitmap.height)*3.2){
    const horizontal=bitmap.width>bitmap.height,span=horizontal?bitmap.width:bitmap.height,minor=horizontal?bitmap.height:bitmap.width;
    const windowSize=Math.min(span,Math.ceil(minor*2.2)),stride=Math.max(1,Math.floor(windowSize*.5)),starts=[];
    for(let start=0;start<span-windowSize;start+=stride)starts.push(start);starts.push(span-windowSize);
    const found=[];
    for(let k=0;k<starts.length;k++){
     const start=starts[k],box=horizontal?{x:start,y:0,width:windowSize,height:bitmap.height}:{x:0,y:start,width:bitmap.width,height:windowSize};
     for(const g of detectGroups(cropBitmap(bitmap,box),{...options,noSplit:true})){
      const entry={...g,cx:g.cx+box.x,cy:g.cy+box.y};
      found.push(entry);
     }
     progress(options,'base-windows',(k+1)/starts.length);
    }
    const merged=[];
    for(const entry of found.sort((a,b)=>b.score-a.score))if(!merged.some(v=>Math.hypot(v.cx-entry.cx,v.cy-entry.cy)<Math.min(v.size,entry.size)*.4))merged.push(entry);
    return merged.map(v=>{const size=v.size*1.55,x=clamp(v.cx-size/2,0,bitmap.width),y=clamp(v.cy-size/2,0,bitmap.height);return {...v,bbox:{x,y,width:Math.min(size,bitmap.width-x),height:Math.min(size,bitmap.height-y)}};}).sort((a,b)=>Math.abs(a.cy-b.cy)<Math.min(a.size,b.size)*.5?a.cx-b.cx:a.cy-b.cy);
   }
   if(!options.noSplit){
    const regions=separatedRegions(bitmap);
    if(regions.length>1&&regions.length<=50){
     const found=[],missed=[];
     function scan(box,retry=false){
      const groups=detectGroups(cropBitmap(bitmap,box),{...options,noSplit:true});
      if(!retry&&!groups.length)missed.push(box);
      if(retry&&(groups.length!==1||Math.hypot(groups[0].cx-box.width/2,groups[0].cy-box.height/2)>.15*groups[0].size
        ||groups[0].size<.7*Math.max(box.width,box.height)))return;
      for(const g of groups){const entry={...g,cx:g.cx+box.x,cy:g.cy+box.y,bbox:{...g.bbox,x:g.bbox.x+box.x,y:g.bbox.y+box.y}};
       if(!found.some(v=>Math.hypot(v.cx-entry.cx,v.cy-entry.cy)<Math.min(v.size,entry.size)*.4))found.push(entry);
      }
     }
     for(let i=0;i<regions.length;i++){
      scan(regions[i]);progress(options,'base-regions',(i+1)/regions.length);
     }
     if(found.length)for(const box of seamCrops(missed,found))scan(box,true);
     if(found.length)return found.sort((a,b)=>Math.abs(a.cy-b.cy)<Math.min(a.size,b.size)*.5?a.cx-b.cx:a.cy-b.cy);
    }
   }
   const coarse=scaled(bitmap,options.coarseSide||192),b=inkBounds(coarse);
   // Downsampling can erase thin strokes even when the source has ink.
   // Skip only this window so other spirals can still be fitted.
   if(!b)return [];
   const target=dilate(coarse,1),probe=baseTemplate.probeData(96),negProbe=baseTemplate.probeNegativeData(64);
   const maxDim=Math.max(b.width,b.height),sizes=[];
   for(let sz=Math.max(22,Math.min(b.width,b.height)*.22);sz<=maxDim*1.35;sz*=1.10)sizes.push(sz);
   // A five-pixel centre grid can step over an entire valid pose in a small,
   // densely overlaid base. Keep the same bounded candidate budget and final
   // pixel thresholds, but sample centres closely enough to preserve those poses.
   const best=[],step=3,seedFloor=.52,fastSeeds=options.coarsePruning!==false&&boundedInk(target);
   const grid=fastSeeds?baseSeedGrid(target,probe,b,step):null;
   for(let si=0;si<sizes.length;si++){
    const size=sizes[si];
    for(let rotation=-180;rotation<180;rotation+=15){
     const c=Math.cos(rad(rotation))*size,s=Math.sin(rad(rotation))*size;
     if(grid)grid.project(c,s,seedFloor);
     // Skip the whole rejected axis before consulting the current top 64.
     for(let cy=b.y;cy<=b.y+b.height;cy+=step){
      if(grid&&grid.row[cy]<0)continue;
      for(let cx=b.x;cx<=b.x+b.width;cx+=step){
       if(grid&&grid.col[cx]<0)continue;
       const floor=best.length>=64?Math.max(seedFloor,best.at(-1).score):seedFloor;
       const m=grid?grid.score(negProbe,cx,cy,c,s,size,floor):
        fastSeeds?fastBaseSeed(target,probe,negProbe,cx,cy,c,s,size,floor):support(target,probe.pts,{cx,cy,size,rotation},null,negProbe.pts);
       if(m&&m.score>seedFloor&&m.visible>.92)insertTop(best,{cx,cy,size,rotation,...m},64,10,15);
      }
     }
    }
    progress(options,'base-coarse',(si+1)/sizes.length);
   }
   const medium=scaled(bitmap,384),near=dilate(medium,1),factor=medium.scale/coarse.scale,refined=[];
   const exactByFirst=new Map(),bestByAnchor=new Map(),baseFloor=(options.baseThreshold??.81)-1e-9;
   const poseKey=p=>[p.cx,p.cy,p.size,p.rotation].join("|");
   for(let i=0;i<best.length;i++){
    const p=best[i],initial={cx:p.cx*factor,cy:p.cy*factor,size:p.size*factor,rotation:p.rotation};
    const first=refine(near,baseTemplate,initial,null,{samples:200,steps:[6,4,2,1],background:true,coarsePruning:options.coarsePruning});
    const firstKey=poseKey(first);
    let exact=exactByFirst.get(firstKey);
    if(!exact){
     exact=refine(medium,baseTemplate,first,null,{samples:480,steps:[2,1,.5],background:true,lastStepFloor:baseFloor,coarsePruning:options.coarsePruning});
     exactByFirst.set(firstKey,exact);
    }
    if(exact.score>=(options.baseThreshold??.81)&&exact.visible>.97){
     // A coarse angular shoulder can survive local descent in crowded ink.
     // Restart either side of the same supported pose; replace it only with a
     // stronger fully visible pixel fit. This never relaxes the admission floor.
     const anchor=exact,anchorKey=poseKey(anchor);
     if(bestByAnchor.has(anchorKey))exact=bestByAnchor.get(anchorKey);
     else{
      for(const delta of [-12,12]){
       const alternate=refine(medium,baseTemplate,{...anchor,rotation:normalize(anchor.rotation+delta)},null,{samples:480,steps:[6,3,1,.5],background:true,lastStepFloor:exact.score,coarsePruning:options.coarsePruning});
       if(alternate.visible>.97&&alternate.score>exact.score)exact=alternate;
      }
      bestByAnchor.set(anchorKey,exact);
     }
    }
    if(exact.score>=(options.baseThreshold??.81)&&exact.visible>.97){
     const v={...exact,cx:exact.cx/medium.scale,cy:exact.cy/medium.scale,size:exact.size/medium.scale};
     insertTop(refined,v,50,v.size*.40);
    }progress(options,'base-refine',(i+1)/Math.max(1,best.length));
   }
   const accepted=[];
   for(const v of refined){
    if(accepted.some(a=>Math.hypot(v.cx-a.cx,v.cy-a.cy)<Math.min(v.size,a.size)*.42))continue;
    const size=v.size*1.55,x=clamp(v.cx-size/2,0,bitmap.width),y=clamp(v.cy-size/2,0,bitmap.height);
    accepted.push({...v,bbox:{x,y,width:Math.min(size,bitmap.width-x),height:Math.min(size,bitmap.height-y)}});
   }
   return accepted.sort((a,b)=>Math.abs(a.cy-b.cy)<Math.min(a.size,b.size)*.5?a.cx-b.cx:a.cy-b.cy);
  }
  function fitGroup(bitmap,hint=null,options={}){
   let base=hint?.base||hint;
   if(!base?.size)base=detectGroups(bitmap,options).sort((a,b)=>b.score-a.score)[0];
   if(!base)return {base:null,items:[],diagnostics:{reason:'No supported large spiral'}};
   const image=scaled(bitmap,options.fitSide||440),coarse=scaled(bitmap,options.letterCoarseSide||240),target=dilate(coarse,1);
   const baseSmall={cx:base.cx*coarse.scale,cy:base.cy*coarse.scale,size:base.size*coarse.scale,rotation:base.rotation};
   const baseFine={cx:base.cx*image.scale,cy:base.cy*image.scale,size:base.size*image.scale,rotation:base.rotation};
   const baseSmallMask=dilate(placedMask(baseTemplate,baseSmall,coarse),1),baseFineMask=dilate(placedMask(baseTemplate,baseFine,image),1);
   const defaultSize=baseSmall.size*.38,reach=baseSmall.size*.85;
   const x0=Math.max(0,baseSmall.cx-reach),x1=Math.min(coarse.width-1,baseSmall.cx+reach),y0=Math.max(0,baseSmall.cy-reach),y1=Math.min(coarse.height-1,baseSmall.cy+reach);
   const letterNames=Object.keys(letters),proposals=[],locations=[];
   // The boundary band has its own proposal budget: extra near-edge starts
   // must not evict established interior poses before pixel refinement.
   // Small screenshot strokes can fall between four-pixel seed centres.
   // Denser starts retain the same per-letter proposal and refinement budgets.
   for(let cy=y0;cy<=y1;cy+=2)for(let cx=x0;cx<=x1;cx+=2){const m=measureLocator(baseSmall,{x:cx,y:cy});if(m&&m.r<=m.outer+bandMargin)locations.push({cx,cy,edge:m.r>m.outer+1e-7});}
   // Opt-out supports exact regression comparisons. Unbounded custom inputs
   // keep full evaluation.
   const coarseGate=options.coarsePruning===false||target.ink.some(v=>!Number.isFinite(v)||v<0||v>1)?null:.69;
   const flags=coarseGate===null?null:uniqueFlags(baseSmallMask),upper=flags&&seedCeilings(target,flags);
   const sizes=[.94,1,1.06].map(ratio=>defaultSize*ratio);
   for(const p of locations){const bearing=Math.atan2(p.cy-baseSmall.cy,p.cx-baseSmall.cx)*180/Math.PI-90;p.angles=[-25,-10,0,10,25].map(delta=>{const rotation=normalize(bearing+delta);return {delta,rotation,c:Math.cos(rad(rotation)),s:Math.sin(rad(rotation))};});}
   for(let li=0;li<letterNames.length;li++){
    const letter=letterNames[li],probe=letters[letter].probeData(64),top=[],edgeTop=[];
    for(const {cx,cy,edge,angles} of locations){
     for(const size of sizes)for(const angle of angles){
      const list=edge?edgeTop:top,floor=list.length>=8?Math.max(.69,list.at(-1).score):.69;
      const m=coarseGate===null?support(target,probe.pts,{cx,cy,size,rotation:angle.rotation,delta:angle.delta},baseSmallMask):fastLetterSeed(target,probe,cx,cy,angle.c*size,angle.s*size,flags,floor,size,upper);
      if(m&&m.score>.69&&m.uniqueFraction>.35&&m.visible>.95)insertTop(list,{cx,cy,size,rotation:angle.rotation,delta:angle.delta,...m,letter},8,defaultSize*.30);
     }
    }
    proposals.push(...top,...edgeTop);progress(options,'letters-coarse',(li+1)/letterNames.length);
   }
   const factor=image.scale/coarse.scale,near=dilate(image,1),refined=[];
   const settings={bearingBase:baseFine,minSize:baseFine.size*.33,maxSize:baseFine.size*.44,coarsePruning:options.coarsePruning};
   const proposalSettings={...settings,samples:180,steps:[4,2,1]},rivalSettings={...settings,samples:150,steps:[4,2]};
   const fineSettings={...settings,samples:420,steps:[2,1,.5]},fineByLetter=new Map();
   const pruneFine=options.coarsePruning!==false&&boundedInk(image);
   function finePose(letter,first,lastStepFloor){
    if(!fineByLetter.has(letter))fineByLetter.set(letter,{fineExact:new Map(),fineBelow:new Map()});
    const {fineExact,fineBelow}=fineByLetter.get(letter),key=[first.cx,first.cy,first.size,first.delta].join('|');
    if(fineExact.has(key))return fineExact.get(key);
    if(lastStepFloor!==-Infinity&&lastStepFloor>=fineBelow.get(key))return null;
    const res=refine(image,letters[letter],first,baseFineMask,{...fineSettings,lastStepFloor});
    if(lastStepFloor===-Infinity||res.score>lastStepFloor)fineExact.set(key,res);
    else fineBelow.set(key,Math.max(fineBelow.get(key)??-Infinity,lastStepFloor));
    return res;
   }
   for(let i=0;i<proposals.length;i++){
    const p=proposals[i],template=letters[p.letter],initial={...p,cx:p.cx*factor,cy:p.cy*factor,size:p.size*factor};
    let final=null,finalIdx=Infinity;
    const restarts=[-25,-10,0,10,25].map((delta,idx)=>({idx,first:refine(near,template,{...initial,delta},baseFineMask,proposalSettings)}));
    if(pruneFine)restarts.sort((a,b)=>b.first.score-a.first.score||a.idx-b.idx);
    for(const {first,idx} of restarts){
     const floor=pruneFine?Math.max(.72,final?.score??.72):-Infinity;
     let next=finePose(p.letter,first,floor);
     // A cached ceiling can include equality. An earlier restart may win
     // that tie, so require an exact result at the incumbent score.
     if(!next&&idx<finalIdx&&final)next=finePose(p.letter,first,floor-1e-12);
     if(next&&(!pruneFine||next.score>.72)&&(final===null||next.score>final.score||next.score===final.score&&idx<finalIdx)
       &&containsLocator(baseFine,{x:next.cx,y:next.cy})){final=next;finalIdx=idx;}
    }
    if(final&&final.score>.72&&final.uniqueFraction>.35)refined.push({...final,letter:p.letter});
    progress(options,'letters-refine',(i+1)/Math.max(1,proposals.length));
   }
   refined.sort((a,b)=>b.score-a.score);
   let chosen=[];const explained=baseFineMask.ink.slice(),diagnostics={proposals:proposals.length,refined:refined.length,topScores:refined.slice(0,12).map(p=>({letter:p.letter,score:p.score,x:p.cx/image.scale,y:p.cy/image.scale}))};
   for(const p of refined){
    if(chosen.length>=6)break;
    if(chosen.some(v=>Math.hypot(v.cx-p.cx,v.cy-p.cy)<Math.min(v.size,p.size)*.28))continue;
    // Keep a well-supported but weak location available for manual review.
    // This is a proposal floor only; it never lowers the confirmation floor.
    const confirmationFloor=options.letterThreshold??.86;
    if(p.score<Math.min(confirmationFloor,.78)||p.visible<.97)continue;
    const points=letters[p.letter].probePoints(420),novel=support(image,points,p,{width:image.width,height:image.height,ink:explained});
    if(novel.uniqueFraction<.24||novel.uniqueSupport<.70)continue;
    const weakProposal=p.score<confirmationFloor||novel.uniqueSupport<.78;
    const alternatives=refined.filter(v=>Math.hypot(v.cx-p.cx,v.cy-p.cy)<p.size*.35),distinct=[],rivals=[];
    // Every accepted location is compared against all 26 letters, including
    // classes pruned by the global coarse search; a missing runner-up is not confidence.
    for(const letter of letterNames){
     let alternate=alternatives.filter(v=>v.letter===letter).sort((a,b)=>b.score-a.score)[0]||null;
     const first=refine(near,letters[letter],{...p,letter},baseFineMask,rivalSettings);
     const next=finePose(letter,first,-Infinity);
     // A stronger excluded rival is still evidence of ambiguity. Removing its
     // locator must not turn a near-boundary wrong letter into a confident one.
     rivals.push({...next,letter,score:Math.max(alternate?.score??0,next.score),outside:!containsLocator(baseFine,{x:next.cx,y:next.cy})});
     if(containsLocator(baseFine,{x:next.cx,y:next.cy})&&(!alternate||next.score>alternate.score))alternate={...next,letter};
     if(alternate)distinct.push(alternate);
    }
    distinct.sort((a,b)=>b.score-a.score);
    if(!distinct.length)continue;
    // Two well-separated seeds can share the very same refined pose in
    // their wider rival windows. Keep the second seed's independent ink
    // when it still beats every other legal class. Retain ties and all
    // competing scores, including outside rivals, for the usual checks.
    const leader=distinct[0];
    if(!weakProposal&&p.letter===leader.letter&&p.score<leader.score&&p.score>(distinct[1]?.score??0)
      &&chosen.some(item=>item.candidates[0]===leader))distinct[0]=p;
    const winner=distinct[0],margin=distinct.length>1?winner.score-Math.max(...rivals.filter(r=>r.letter!==winner.letter).map(r=>r.score)):0;
    const item={...winner,weakProposal,letter:weakProposal||margin<(options.marginThreshold??.04)?null:winner.letter,matchedLetter:winner.letter,margin,outsideRivals:rivals.filter(r=>r.outside),candidates:distinct.slice(0,26)};
    chosen.push(item);
    const mask=placedMask(letters[winner.letter],winner,image);for(let i=0;i<explained.length;i++)explained[i]=Math.max(explained[i],mask.ink[i]);
   }
   progress(options,'letters-joint',0);
   // Return to original local pixels for joint verification. Cap memory on
   // large uploads; do not enlarge small sources or invent missing detail.
   const verification=scaled(bitmap,900),verifyFactor=verification.scale/image.scale;
   const upscale=p=>({...p,cx:p.cx*verifyFactor,cy:p.cy*verifyFactor,size:p.size*verifyFactor});
   const downscale=p=>({...p,cx:p.cx/verifyFactor,cy:p.cy/verifyFactor,size:p.size/verifyFactor});
   const larger=chosen.map(p=>({...upscale(p),candidates:p.candidates.map(upscale),outsideRivals:p.outsideRivals.map(upscale)}));
   const jointBase=upscale(baseFine);
   chosen=jointRank(verification,jointBase,larger).map(p=>({...downscale(p),candidates:p.candidates.map(downscale)}));
   base={...base,cx:jointBase.cx/verification.scale,cy:jointBase.cy/verification.scale,size:jointBase.size/verification.scale,rotation:jointBase.rotation,score:jointBase.score,support:jointBase.support,uniqueSupport:jointBase.uniqueSupport,uniqueFraction:jointBase.uniqueFraction,visible:jointBase.visible,negativeInk:jointBase.negativeInk};
   progress(options,'letters-complete',1);
   const convert=p=>({letter:p.letter,x:p.cx/image.scale,y:p.cy/image.scale,size:p.size/image.scale,rotation:p.rotation,score:p.score});
   return {base,items:chosen.map(p=>({...convert(p),method:'joint-pixel',margin:p.margin,candidates:p.candidates.map(convert),uniqueSupport:p.uniqueSupport,uniqueFraction:p.uniqueFraction})),diagnostics};
  }
  function jointRank(bitmap,base,chosen){
   // Explain the full image as a union of base + letter masks. Unlike one-way
   // ink coverage, reconstruction penalizes both missing and invented strokes.
   // Keep outside poses ONLY as uncertainty evidence, never as selectable items.
   let bm=placedMask(baseTemplate,base,bitmap).ink;const emptyPose={indices:new Uint32Array(),values:new Float32Array(),outside:true};
   const pool=chosen.map(p=>[...p.candidates,...p.outsideRivals].map(c=>{
    const {x0,x1,y0,y1,at}=maskSampler(letters[c.letter],c,bitmap),indices=[],values=[];
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
     const v=at(x,y);if(v>.005){indices.push(y*bitmap.width+x);values.push(v);}
    }
    return {...c,indices:Uint32Array.from(indices),values:Float32Array.from(values)};
   }));
   const selected=pool.map(cs=>cs[0]);
   function otherInk(slot){
    const other=bm.slice();
    selected.forEach((p,i)=>{if(i!==slot)for(let k=0;k<p.indices.length;k++){const j=p.indices[k];other[j]=Math.max(other[j],p.values[k]);}});
    return other;
   }
   // Broad patches can cover both the strokes and the spaces between them.
   // Compare each independent stroke pixel with nearby template gaps, ignoring
   // the base and other fitted glyphs. At the boundary, keep the original
   // single-edge test so a confirmation veto cannot alter the fitted pose.
   function flatInk(p,other,maxEdgeFraction=0){
    const {width:w,height:h,ink}=bitmap,r=Math.max(1,Math.round(p.size*.05));
    const {at}=maskSampler(letters[p.letter],p,bitmap);
    let pairs=0,contrast=0,edges=0;
    function edge(j,x,y){
     if(x<0||y<0||x>=w||y>=h)return;
     const q=y*w+x;
     if(other[q]>=.25||at(x,y)>=.1)return;
     const delta=ink[j]-ink[q];
     contrast+=delta;pairs++;
     if(delta>=.25)edges++;
    }
    for(let k=0;k<p.indices.length;k++){
     const j=p.indices[k];if(p.values[k]<=.7||other[j]>=.25)continue;
     const x=j%w,y=(j/w)|0;
     edge(j,x-r,y);edge(j,x+r,y);edge(j,x,y-r);edge(j,x,y+r);
    }
    return pairs>=32&&contrast<.1*pairs&&edges<=maxEdgeFraction*pairs;
   }
   // Quarter-pixel polishing keeps each rival on its original side of
   // the line. Recheck an excluded winner only if it has no legal copy.
   // Search both ways without projecting the fit onto the boundary.
   function edgePeak(ranked,other){
    const p=ranked[0];
    if(!p.outside||ranked.some(q=>!q.outside&&q.letter===p.letter))return null;
    const rival=ranked.find(q=>q.letter!==p.letter);
    if(!rival||p.benefit<=0||(p.benefit-rival.benefit)/Math.max(1,p.benefit)<.08)return null;
    const m=measureLocator(base,{x:p.cx,y:p.cy});
    if(!m||Math.abs(m.r-m.outer-bandMargin)*base.size/assets.base.width>.5)return null;
    const fine=1/32;
    let best={...p,benefit:renderedBenefit(p,other)};
    for(const step of [.25,.125,.0625,fine])for(let pass=0;pass<2;pass++){
     let next=best;
     for(const field of ['cx','cy','size','rotation'])for(const sign of [-1,1]){
      const trial={...best,[field]:best[field]+sign*step};
      if(Math.hypot(trial.cx-p.cx,trial.cy-p.cy)>.5||trial.size<base.size*.33||trial.size>base.size*.44)continue;
      trial.rotation=normalize(trial.rotation);
      const bearing=Math.atan2(trial.cy-base.cy,trial.cx-base.cx)*180/Math.PI-90;
      if(Math.abs(normalize(trial.rotation-bearing))>30)continue;
      const benefit=renderedBenefit(trial,other);
      if(benefit>next.benefit)next={...trial,benefit};
     }
     if(next===best)break;best=next;
    }
    // Require a legal peak stable to one last grid step on either axis.
    for(const [dx,dy] of [[0,0],[fine,0],[-fine,0],[0,fine],[0,-fine]]){
     if(!containsLocator(base,{x:best.cx+dx,y:best.cy+dy}))return null;
    }
    const peak=rendered(best,other);
    if(peak.benefit<=p.benefit||flatInk(peak,other))return null;
    const ink=support(bitmap,letters[p.letter].points(420),peak,{ink:other});
    if(ink.score<.86||ink.visible<.97||ink.uniqueFraction<=.35||ink.uniqueSupport<.78)return null;
    peak.outside=false;
    return peak;
   }
   function rank(slot,other=otherInk(slot),verify=false){
    const ranked=pool[slot].map(p=>{let benefit=0;
     for(let k=0;k<p.indices.length;k++){const j=p.indices[k],before=other[j],after=Math.max(before,p.values[k]),target=bitmap.ink[j];benefit+=(target-before)**2-(target-after)**2;}
     return {...p,benefit};
    }).sort((a,b)=>b.benefit-a.benefit);
    if(verify){
     const peak=edgePeak(ranked,other);
     if(peak)ranked[0]=peak;
     const best=ranked.find(p=>!p.outside);
     // A scratch across a flat patch can create a few high-contrast
     // pairs. Veto confirmation when those pairs are sparse and
     // the mean stroke-to-gap contrast is low. Keep the slot.
     if(best)best.flatInk=flatInk(best,other,1/8);
    }
    return ranked;
   }
   for(let pass=0;pass<3;pass++)for(let i=0;i<selected.length;i++)selected[i]=rank(i).find(p=>!p.outside)||emptyPose;

   // Bounded pixel-objective coordinate descent; labels/centres are never supplied.
   const renderedBenefit=(p,other)=>rasterBenefit(p.letter?letters[p.letter]:baseTemplate,p,bitmap,other);
   function rendered(p,other){
    const indices=[],values=[],benefit=rasterBenefit(p.letter?letters[p.letter]:baseTemplate,p,bitmap,other,indices,values);
    return {...p,benefit,indices:Uint32Array.from(indices),values:Float32Array.from(values)};
   }
   function polish(passes){   for(let pass=0;pass<passes;pass++)for(let slot=0;slot<selected.length;slot++){
    const other=otherInk(slot),alternatives=rank(slot,other).slice(0,3);
    for(const initial of alternatives){
     let best={...initial,benefit:renderedBenefit(initial,other)};
     for(const step of [1,.5,.25])for(let repeat=0;repeat<2;repeat++){
      let next=best;
      for(const field of ['cx','cy','size','rotation'])for(const sign of [-1,1]){
       const trial={...best,[field]:best[field]+sign*step};trial.rotation=normalize(trial.rotation);
       if(Math.abs(trial.cx-initial.cx)>3||Math.abs(trial.cy-initial.cy)>3||Math.abs(trial.size-initial.size)>3||Math.abs(normalize(trial.rotation-initial.rotation))>3)continue;
       if(trial.size<base.size*.33||trial.size>base.size*.44)continue;
       const bearing=Math.atan2(trial.cy-base.cy,trial.cx-base.cx)*180/Math.PI-90;
       if(Math.abs(normalize(trial.rotation-bearing))>30)continue;
       if(containsLocator(base,{x:trial.cx,y:trial.cy})===!!initial.outside)continue;
       const benefit=renderedBenefit(trial,other);if(benefit>next.benefit)next={...trial,benefit};
      }
      if(next===best)break;best=next;
     }
     best=rendered(best,other);
     // The existing coverage floor still applies to the refined physical pose.
     const measured=support(bitmap,letters[best.letter].points(420),best,{width:bitmap.width,height:bitmap.height,ink:bm});
     best={...best,...measured};
     const index=pool[slot].findIndex(p=>p.letter===initial.letter&&!!p.outside===!!initial.outside);if(index>=0)pool[slot][index]=best;
    }
    selected[slot]=rank(slot,other).find(p=>!p.outside)||emptyPose;
   }
}
   polish(2);
   // Refine the base against ink not already owned by selected letter masks.
   const others=new Float32Array(bitmap.ink.length);
   selected.forEach(p=>{for(let k=0;k<p.indices.length;k++){const j=p.indices[k];others[j]=Math.max(others[j],p.values[k]);}});
   const initialBase={...base};let fittedBase={...initialBase,benefit:renderedBenefit(initialBase,others)};
   for(const step of [2,1,.5,.25,.125])for(let repeat=0;repeat<3;repeat++){
    let next=fittedBase;
    for(const field of ['cx','cy','size','rotation'])for(const sign of [-1,1]){
     const trial={...fittedBase,[field]:fittedBase[field]+sign*step};trial.rotation=normalize(trial.rotation);
     if(Math.abs(trial.cx-initialBase.cx)>3||Math.abs(trial.cy-initialBase.cy)>3||Math.abs(trial.size-initialBase.size)>3||Math.abs(normalize(trial.rotation-initialBase.rotation))>5)continue;
     const benefit=renderedBenefit(trial,others);if(benefit>next.benefit)next={...trial,benefit};
    }
    if(next===fittedBase)break;fittedBase=next;
   }
   Object.assign(base,{cx:fittedBase.cx,cy:fittedBase.cy,size:fittedBase.size,rotation:fittedBase.rotation},support(bitmap,baseTemplate.points(480),fittedBase,null,baseTemplate.negativePoints(96)));
   bm=placedMask(baseTemplate,base,bitmap).ink;
   // The final pixel-supported base, not the earlier approximate base, owns locators.
   for(let slot=0;slot<pool.length;slot++){
    pool[slot]=pool[slot].map(p=>({...p,outside:!containsLocator(base,{x:p.cx,y:p.cy})}));
    selected[slot]=rank(slot).find(p=>!p.outside)||emptyPose;
   }
   polish(1);
   return chosen.map((p,i)=>{
    const ranked=rank(i,undefined,true),allowed=ranked.filter(p=>!p.outside).filter((p,i,a)=>a.findIndex(q=>q.letter===p.letter)===i);if(!allowed.length)return null;const best=allowed[0],rivals=ranked.filter(p=>p.letter!==best.letter);
    const margin=rivals.length?(best.benefit-rivals[0].benefit)/Math.max(1,best.benefit):0;
    // Relative reconstruction separation is not a calibrated probability.
    for(const candidate of allowed.slice(0,3))Object.assign(candidate,support(bitmap,letters[candidate.letter].points(420),candidate,{width:bitmap.width,height:bitmap.height,ink:bm}));
    // A retained weak seed can be confirmed only after joint fitting restores
    // the ordinary independent-ink floor as well as score and separation.
    const letter=(!p.weakProposal||best.uniqueSupport>=.78)&&p.margin>=0&&best.benefit>0&&best.score>=.86&&margin>=.08&&!best.flatInk?best.letter:null;
    // A weak proposal must still explain independent source ink after
    // joint fitting; weak or redundant masks do not become phantom slots.
    if(p.weakProposal&&(best.benefit<=0||best.score<.78||best.uniqueSupport<.70||best.uniqueFraction<.24))return null;
    return {...p,...best,letter,margin,candidates:allowed.slice(0,3)};
   }).filter(Boolean);
  }
  function measurePlacement(bitmap,base,item){
   const template=letters[item.letter];if(!template)return null;
   // Fixed pose only. Read base ink at the rounded probes, leaving the
   // dense support loop used by exhaustive search unchanged.
   const {x0,x1,y0,y1,at}=maskSampler(baseTemplate,{cx:base.cx,cy:base.cy,size:base.baseSize??base.size,rotation:base.baseRotation??base.rotation??0},bitmap);
   const points=template.points(1800),count=points.length/2,c=Math.cos(rad(item.rotation))*item.size,s=Math.sin(rad(item.rotation))*item.size;
   const {width:w,height:h,ink}=bitmap;
   let sum=0,unique=0,un=0,visible=0;
   for(let i=0;i<points.length;i+=2){
    const x=Math.round(item.x+points[i]*c-points[i+1]*s),y=Math.round(item.y+points[i]*s+points[i+1]*c);
    if(x<0||x>=w||y<0||y>=h)continue;
    const v=ink[y*w+x];visible++;sum+=v;
    // Outside the raster rectangle the dense mask is zero. An invalid
    // pixel address has no mask entry and supplies no independent ink.
    const b=x>=x0&&x<=x1&&y>=y0&&y<=y1?at(x,y):0;
    if(b<.25&&Number.isFinite(x+y)){unique+=v;un++;}
   }
   const independentFraction=un/count;
   return {overlap:sum/count,independent:independentFraction>=.15?unique/un:null,independentFraction,visible:visible/count};
  }
  // Insert inside create(assets). No expected letters or language are accepted.
  // The base is fixed and results require explicit user acceptance.
  function deepRegion(bitmap,base,region,options={}){
   const finite=Number.isFinite;
   if(!bitmap||!Number.isInteger(bitmap.width)||!Number.isInteger(bitmap.height)||bitmap.width<1||bitmap.height<1||bitmap.width*bitmap.height>12000000||bitmap.ink?.length!==bitmap.width*bitmap.height)throw Error('无效的区域识别图像。');
   for(const value of bitmap.ink)if(!finite(value)||value<0||value>1)throw Error('区域识别像素必须在0至1之间。');
   const fixed={cx:base?.cx,cy:base?.cy,size:base?.baseSize??base?.size,rotation:base?.baseRotation??base?.rotation??0};
   if(!Object.values(fixed).every(finite)||fixed.size<=0)throw Error('区域识别需要有效的大螺旋定位。');
   if(!region||!['x','y','width','height'].every(k=>finite(region[k]))||region.width<=0||region.height<=0)throw Error('请选择有效的识别区域。');
   const allowedOptions=new Set(['onProgress','cancelled','maxCandidates','seedLimit','coarsePruning']);
   if(!options||Object.keys(options).some(k=>!allowedOptions.has(k)))throw Error('不支持的区域识别选项。');
   for(const k of ['onProgress','cancelled'])if(options[k]!==undefined&&typeof options[k]!=='function')throw Error('无效的区域识别回调。');
   const limit=options.maxCandidates??12,seeds=options.seedLimit??6;
   if(!Number.isInteger(limit)||limit<1||limit>24||!Number.isInteger(seeds)||seeds<1||seeds>12)throw Error('区域识别预算超出限制。');
   const x0=clamp(region.x,0,bitmap.width),y0=clamp(region.y,0,bitmap.height),x1=clamp(region.x+region.width,0,bitmap.width),y1=clamp(region.y+region.height,0,bitmap.height);
   const roi={x:x0,y:y0,width:Math.max(0,x1-x0),height:Math.max(0,y1-y0)};
   const diagnostics={centres:0,proposals:0,refined:0,source:'pixels-only',baseFixed:true};
   const result=candidates=>({base:{...fixed},region:{...roi},requiresReview:true,candidates,diagnostics});
   const check=()=>{if(options.cancelled?.())throw Error('已取消区域深度识别。');};check();
   if(!roi.width||!roi.height)return result([]);
   // ROI bounds candidate centres, not the visible strokes. Preserve the whole glyph.
   const pad=fixed.size*.44*.85+4,box={x:Math.max(0,Math.floor(x0-pad)),y:Math.max(0,Math.floor(y0-pad))};
   box.width=Math.min(bitmap.width,Math.ceil(x1+pad))-box.x;box.height=Math.min(bitmap.height,Math.ceil(y1+pad))-box.y;
   const crop=cropBitmap(bitmap,box),image=scaled(crop,900),coarse=scaled(crop,320);
   if(!crop.ink.some(v=>finite(v)&&v>.45))return result([]);
   const local=(p,s)=>({cx:(p.cx-box.x)*s,cy:(p.cy-box.y)*s,size:p.size*s,rotation:p.rotation});
   const imageBase=local(fixed,image.scale),coarseBase=local(fixed,coarse.scale);
   const localRegion=s=>({x:(x0-box.x)*s,y:(y0-box.y)*s,width:roi.width*s,height:roi.height*s});
   const ir=localRegion(image.scale),cr=localRegion(coarse.scale);
   const inRectangle=(r,x,y)=>x>=r.x-1e-7&&y>=r.y-1e-7&&x<=r.x+r.width+1e-7&&y<=r.y+r.height+1e-7;
   const centreAllowed=(r,b,p)=>inRectangle(r,p.cx,p.cy)&&containsLocator(b,{x:p.cx,y:p.cy});
   const fineAllowed=p=>centreAllowed(ir,imageBase,p);
   const coarseMask=dilate(placedMask(baseTemplate,coarseBase,coarse),1),fineMask=dilate(placedMask(baseTemplate,imageBase,image),1);
   const baseInk=placedMask(baseTemplate,imageBase,image).ink,target=dilate(coarse,1),near=dilate(image,1);
   const step=Math.max(1.5,Math.sqrt(cr.width*cr.height/600)),centres=[];
   // Include narrow rectangles and both end points without snapping them out of ROI.
   const nx=Math.max(1,Math.ceil(cr.width/step)),ny=Math.max(1,Math.ceil(cr.height/step));
   for(let y=0;y<=ny;y++)for(let x=0;x<=nx;x++){
    const p={cx:cr.x+cr.width*x/nx,cy:cr.y+cr.height*y/ny};
    if(centreAllowed(cr,coarseBase,p))centres.push(p);
   }
   // Close to the pivot, adjacent rows can straddle an entire legal
   // bearing interval. Project the pivot onto each ROI edge only when
   // no existing centre can face that direction within the usual 30°.
   const {cx,cy}=coarseBase;
   if(cx>=cr.x&&cx<=cr.x+cr.width&&cy>=cr.y&&cy<=cr.y+cr.height){
    for(const [ux,uy,r] of [[-1,0,cx-cr.x],[1,0,cr.x+cr.width-cx],[0,-1,cy-cr.y],[0,1,cr.y+cr.height-cy]]){
     if(r<=1e-7||centres.some(q=>{
      const x=q.cx-cx,y=q.cy-cy,along=x*ux+y*uy;
      return along>1e-7&&Math.abs(x*uy-y*ux)*Math.sqrt(3)<=along;
     }))continue;
     const p={cx:cx+r*ux,cy:cy+r*uy};
     if(centreAllowed(cr,coarseBase,p))centres.push(p);
    }
   }
   diagnostics.centres=centres.length;if(!centres.length)return result([]);
   const sizes=[.33,.355,.38,.405,.44].map(ratio=>coarseBase.size*ratio);
   for(const p of centres){
    const bearing=Math.atan2(p.cy-coarseBase.cy,p.cx-coarseBase.cx)*180/Math.PI-90;
    p.angles=[-30,-20,-10,0,10,20,30].map(delta=>{const rotation=normalize(bearing+delta);return {delta,rotation,c:Math.cos(rad(rotation)),s:Math.sin(rad(rotation))};});
   }
   const names=Object.keys(letters),proposals=[],fastSeeds=options.coarsePruning!==false&&boundedInk(target);
   const flags=fastSeeds?uniqueFlags(coarseMask):null,upper=flags&&seedCeilings(target,flags);
   for(let n=0;n<names.length;n++){
    check();const letter=names[n],probe=letters[letter].probeData(96),top=[];
    for(const {cx,cy,angles} of centres){
     for(const size of sizes)for(const angle of angles){
      const floor=top.length>=seeds?Math.max(.69,top.at(-1).score):.69;
      const m=fastSeeds?fastLetterSeed(target,probe,cx,cy,angle.c*size,angle.s*size,flags,floor,size,upper):support(target,probe.pts,{cx,cy,size,rotation:angle.rotation},coarseMask);
      if(m&&m.score>floor&&m.uniqueFraction>.35&&m.visible>.95)insertTop(top,{cx,cy,size,rotation:angle.rotation,delta:angle.delta,...m,letter},seeds,coarseBase.size*.055,15);
     }
    }
    proposals.push(...top);progress(options,'region-coarse',(n+1)/Math.max(1,names.length));
   }
   diagnostics.proposals=proposals.length;
   const factor=image.scale/coarse.scale,refined=[];
   for(let i=0;i<proposals.length;i++){
    check();const p=proposals[i],initial={...p,cx:p.cx*factor,cy:p.cy*factor,size:p.size*factor};
    const settings={samples:180,steps:[4,2,1],bearingBase:imageBase,minSize:imageBase.size*.33,maxSize:imageBase.size*.44,containsCenter:fineAllowed,coarsePruning:options.coarsePruning};
    const first=refine(near,letters[p.letter],initial,fineMask,settings);
    const next=refine(image,letters[p.letter],first,fineMask,{...settings,samples:420,steps:[2,1,.5,.25]});
    if(fineAllowed(next)&&next.score>.72&&next.uniqueFraction>.35&&next.visible>.95)refined.push({...next,letter:p.letter});
    progress(options,'region-refine',(i+1)/Math.max(1,proposals.length));
   }
   diagnostics.refined=refined.length;
   // Compare a full rendered glyph against the untouched crop, excluding base ink.
   // Additional glyphs may overlap this region: this is evidence, never auto-acceptance.
   const pixelBenefit=p=>rasterBenefit(letters[p.letter],p,image,baseInk);
   let ranked=refined.map(p=>({...p,benefit:pixelBenefit(p)})).filter(p=>p.benefit>0).sort((a,b)=>b.benefit-a.benefit);
   const distinct=[];for(const p of ranked)if(!distinct.some(q=>q.letter===p.letter&&Math.hypot(q.cx-p.cx,q.cy-p.cy)<Math.min(q.size,p.size)*.08))distinct.push(p);
   ranked=distinct.slice(0,Math.max(limit,16));
   for(let n=0;n<ranked.length;n++){
    check();const initial=ranked[n];let best=initial;
    for(const step of [1,.5,.25])for(let repeat=0;repeat<2;repeat++){
     let next=best;
     for(const field of ['cx','cy','size','rotation'])for(const sign of [-1,1]){
      const p={...best,[field]:best[field]+step*sign};p.rotation=normalize(p.rotation);
      if(Math.abs(p.cx-initial.cx)>3||Math.abs(p.cy-initial.cy)>3||Math.abs(p.size-initial.size)>3||Math.abs(normalize(p.rotation-initial.rotation))>3)continue;
      const bearing=Math.atan2(p.cy-imageBase.cy,p.cx-imageBase.cx)*180/Math.PI-90;
      if(!fineAllowed(p)||p.size<imageBase.size*.33||p.size>imageBase.size*.44||Math.abs(normalize(p.rotation-bearing))>30)continue;
      const benefit=pixelBenefit(p);if(benefit>next.benefit)next={...p,benefit};
     }
     if(next===best)break;best=next;
    }
    ranked[n]={...best,...support(image,letters[best.letter].probePoints(420),best,{width:image.width,height:image.height,ink:baseInk})};
    progress(options,'region-verify',(n+1)/Math.max(1,ranked.length));
   }
   ranked.sort((a,b)=>b.benefit-a.benefit);
   const candidates=[];
   for(const p of ranked){
    const candidate={letter:p.letter,x:p.cx/image.scale+box.x,y:p.cy/image.scale+box.y,size:p.size/image.scale,rotation:p.rotation,score:p.score,pixelBenefit:p.benefit,uniqueSupport:p.uniqueSupport,uniqueFraction:p.uniqueFraction,visible:p.visible,passesCoverage:p.score>=.86,certain:false,requiresReview:true};
    const bearing=Math.atan2(candidate.y-fixed.cy,candidate.x-fixed.cx)*180/Math.PI-90;
    if(!inRectangle(roi,candidate.x,candidate.y)||!containsLocator(fixed,candidate)||candidate.size<fixed.size*.33-1e-7||candidate.size>fixed.size*.44+1e-7||Math.abs(normalize(candidate.rotation-bearing))>30+1e-7)continue;
    if(candidates.some(q=>q.letter===candidate.letter&&Math.hypot(q.x-candidate.x,q.y-candidate.y)<Math.min(q.size,candidate.size)*.08))continue;
    candidates.push(candidate);if(candidates.length>=limit)break;
   }
   return result(candidates);
  }
  // Read-only diagnostic at supplied poses. Never fit, rank or change them.
  function reconstruct(bitmap,base,items){
   const {width,height}=bitmap;
   if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width*height>1200000||bitmap.ink.length!==width*height)throw Error('对照图尺寸无效。');
   const ink=new Float32Array(width*height);let omitted=0;
   const poses=[[baseTemplate,base],...items.map(p=>[letters[p.letter],{cx:p.x,cy:p.y,size:p.size,rotation:p.rotation}])];
   for(const [template,p] of poses){
    if(!template){omitted++;continue;}
    if(![p.cx,p.cy,p.size,p.rotation].every(Number.isFinite)||p.size<=0)throw Error('对照位置无效。');
    const mask=placedMask(template,p,bitmap).ink;for(let i=0;i<ink.length;i++)ink[i]=Math.max(ink[i],mask[i]);
   }
   const unexplained=new Float32Array(ink.length),extra=new Float32Array(ink.length);
   for(let i=0;i<ink.length;i++){const delta=bitmap.ink[i]-ink[i];unexplained[i]=Math.max(0,delta);extra[i]=Math.max(0,-delta);}
   return {width,height,ink,unexplained,extra,omitted};
  }
  return {binarize,detectGroups,fitGroup,measurePlacement,deepRegion,reconstruct};
 }
 return {create,binarize,createLocatorBoundary,createRecognitionBoundary};
});
