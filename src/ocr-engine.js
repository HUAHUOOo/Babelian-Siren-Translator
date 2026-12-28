/* Image-only recognition. IDs are opaque: no alphabet, dictionary or language model. */
(function(root,factory){
  const compact=typeof module==='object'&&module.exports&&typeof require==='function'?require('./compact-codec.js'):root.BabelianCompact;
  const api=factory(compact);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BabelianOCR=api;
  api.workerSource=()=>{
    const codec=compact?._source?`const BabelianCompact=(${compact._source})();`:'';
    return `${codec}const OCR=(${factory.toString()})(typeof BabelianCompact!=='undefined'?BabelianCompact:null);let cachedTemplates=null,cachedVector=null;onmessage=async e=>{try{const d=e.data;if(d.templates!==undefined)cachedTemplates=d.templates;if(d.options&&d.options.vectorProfile!==undefined)cachedVector=d.options.vectorProfile;const opts=d.options||{};const runOpts=opts.vectorProfile!==undefined||!cachedVector?opts:{...opts,vectorProfile:cachedVector};const r=await OCR.recognize(d.image,d.templates??cachedTemplates,runOpts,p=>postMessage({progress:p}));postMessage({result:r});}catch(e){postMessage({error:e.message});}};`;
  };
})(typeof globalThis!=='undefined'?globalThis:this,function(Compact){
  'use strict';
  const SIZE=32,SAMPLED_XS0=new Int32Array(64),SAMPLED_XS1=new Int32Array(64);
  let lastYield=0;
  async function yieldSlice(force=false){
    const now=Date.now();
    if(force||now-lastYield>=16){await new Promise(resolve=>setTimeout(resolve,0));lastYield=Date.now();}
  }
  // Each 32-bit word is two independent 16-bit population counts.
  const BIT_COUNTS=new Uint8Array(1<<16);
  for(let i=1;i<BIT_COUNTS.length;i++)BIT_COUNTS[i]=BIT_COUNTS[i>>>1]+(i&1);
  function pop(n){return BIT_COUNTS[n&0xffff]+BIT_COUNTS[n>>>16];}
  function bounds(m,x0=0,y0=0,x1=m.width,y1=m.height){
    let left=x1,top=y1,right=-1,bottom=-1;
    const {data,width}=m;
    const integral=Number.isSafeInteger(x0)&&Number.isSafeInteger(x1);
    // Only the first and last ink in a row can extend its horizontal bounds.
    // Once the right edge is known, never search to its left for a new one.
    for(let y=y0;y<y1;y++){
      const offset=y*width;
      if(!integral){
        for(let x=x0;x<x1;x++)if(data[offset+x]){left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}
        continue;
      }
      let x=x0;
      while(x<x1&&!data[offset+x])x++;
      if(x>=x1)continue;
      left=Math.min(left,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
      for(let end=x1-1;end>right;end--)if(data[offset+end]){right=end;break;}
    }
    return right<left?null:{x:left,y:top,width:right-left+1,height:bottom-top+1};
  }
  function grayImage(image){
    const {width,height,data}=image;
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width*height>12000000||data.length!==width*height*4)throw Error('图像尺寸不支持，请裁剪后重试（最多1200万像素）。');
    const gray=new Uint8Array(width*height),hist=new Uint32Array(256);
    for(let i=0;i<gray.length;i++){
      const a=data[i*4+3]/255;
      gray[i]=Math.round((data[i*4]*.299+data[i*4+1]*.587+data[i*4+2]*.114)*a+255*(1-a));hist[gray[i]]++;
    }
    return {gray,hist};
  }
  function otsu(hist,total){
    let sum=0;for(let i=0;i<256;i++)sum+=hist[i]*i;
    let weight=0,partial=0,max=-1,threshold=127;
    for(let i=0;i<255;i++){
      weight+=hist[i];partial+=hist[i]*i;if(!weight||weight===total)continue;
      const delta=partial/weight-(sum-partial)/(total-weight),variance=weight*(total-weight)*delta*delta;
      if(variance>max){max=variance;threshold=i;}
    }
    return threshold;
  }
  function binarizeGray(gray,hist,width,height,options={}){
    const threshold=options.threshold==null?otsu(hist,gray.length):Math.max(0,Math.min(254,Number(options.threshold)));
    let polarity=options.polarity||'auto';
    if(polarity==='auto'){
      let light=0,total=0;
      for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(x<2||y<2||x>=width-2||y>=height-2){total++;light+=gray[y*width+x]>threshold;}
      polarity=light>=total/2?'dark':'light';
    }
    const data=new Uint8Array(gray.length);let count=0;
    if(polarity==='light'){for(let i=0;i<data.length;i++){const v=gray[i]>threshold?1:0;data[i]=v;count+=v;}}
    else{for(let i=0;i<data.length;i++){const v=gray[i]<=threshold?1:0;data[i]=v;count+=v;}}
    if(count===data.length||count===0)return {width,height,data:new Uint8Array(data.length),threshold,polarity};
    return {width,height,data,threshold,polarity};
  }
  function binarize(image,options={}){
    const {gray,hist}=grayImage(image);
    return binarizeGray(gray,hist,image.width,image.height,options);
  }
  // Precompute coordinates, not pixels. Keep the four subpixel samples and
  // >=2 vote bit-for-bit identical at both descriptor resolutions. Avoid a
  // global descriptor cache: correction masks may change in place.
  function sampledRows(mask,box,size,rows=new Uint32Array(size*(size>>>5))){
    const mw=mask.width,mw1=mw-1,mh1=mask.height-1,md=mask.data,bx=box.x,by=box.y,bw=box.width,bh=box.height;
    const stride=size>>>5,xs0=SAMPLED_XS0,xs1=SAMPLED_XS1;
    let count=0;
    for(let x=0;x<size;x++){
      const a=Math.floor(bx+(x+.25)*bw/size),b=Math.floor(bx+(x+.75)*bw/size);
      xs0[x]=a>mw1?mw1:a;xs1[x]=b>mw1?mw1:b;
    }
    let prevY0=-1,prevY1=-1,prevLo=0,prevHi=0,prevCnt=0;
    for(let y=0;y<size;y++){
      const ry0=Math.floor(by+(y+.25)*bh/size),ry1=Math.floor(by+(y+.75)*bh/size);
      const y0=(ry0>mh1?mh1:ry0)*mw,y1=(ry1>mh1?mh1:ry1)*mw;
      if(y0===prevY0&&y1===prevY1){
        if(stride===1)rows[y]=prevLo;else{rows[y*2]=prevLo;rows[y*2+1]=prevHi;}
        count+=prevCnt;continue;
      }
      prevY0=y0;prevY1=y1;
      let lo=0,hi=0;
      // Pack each vote directly. A repeated source row needs just one ink sample.
      if(y0===y1){
        for(let x=0;x<32;x++)lo|=((md[y0+xs0[x]]|md[y0+xs1[x]])!==0)<<x;
        if(stride===2)for(let x=0;x<32;x++)hi|=((md[y0+xs0[x+32]]|md[y0+xs1[x+32]])!==0)<<x;
      }else{
        for(let x=0;x<32;x++)lo|=(md[y0+xs0[x]]+md[y0+xs1[x]]+md[y1+xs0[x]]+md[y1+xs1[x]]>=2)<<x;
        if(stride===2)for(let x=0;x<32;x++)hi|=(md[y0+xs0[x+32]]+md[y0+xs1[x+32]]+md[y1+xs0[x+32]]+md[y1+xs1[x+32]]>=2)<<x;
      }
      prevLo=lo>>>0;prevHi=hi>>>0;
      if(stride===1){rows[y]=prevLo;prevCnt=pop(prevLo);}
      else{rows[y*2]=prevLo;rows[y*2+1]=prevHi;prevCnt=pop(prevLo)+pop(prevHi);}
      count+=prevCnt;
    }
    return {rows,count};
  }
  function fineDescriptor(mask,box,scratch){
    const size=64,{rows,count}=sampledRows(mask,box,size,scratch?.fineRows),wide=scratch?.fineWide||new Uint32Array(size*2);
    for(let y=0;y<size;y++){
      const left=rows[y*2]|(rows[(y-1)*2]||0)|(rows[(y+1)*2]||0),right=rows[y*2+1]|(rows[(y-1)*2+1]||0)|(rows[(y+1)*2+1]||0);
      wide[y*2]=left|(left<<1)|(left>>>1)|(right<<31);
      wide[y*2+1]=right|(right<<1)|(right>>>1)|(left>>>31);
    }
    return {rows,wide,count};
  }
  function fineScore(a,b){
    let overlap=0,near1=0,near2=0;
    const ar=a.rows,br=b.rows,aw=a.wide,bw=b.wide;
    for(let i=0;i<ar.length;i++){
      const x=ar[i],y=br[i],same=x&y,ab=x&bw[i],ba=y&aw[i];
      overlap+=pop(same);near1+=pop(ab);near2+=pop(ba);
    }
    const total=a.count+b.count;
    return total ? .64*(2*overlap/total)+.36*((near1+near2)/total) : 0;
  }
  function describe(mask,box=bounds(mask),detail=true){
    return describeBox(mask,box,detail);
  }
  function describeBox(mask,box,detail,scratch){
    if(!box)return null;
    const {rows,count}=sampledRows(mask,box,SIZE,scratch?.rows),wide=scratch?.wide||new Uint32Array(SIZE);
    for(let y=0;y<SIZE;y++){
      let r=rows[y]|(rows[y-1]||0)|(rows[y+1]||0);wide[y]=r|(r<<1)|(r>>>1);
    }
    return {rows,wide,count,ratio:box.width/box.height,...(detail?{fine:fineDescriptor(mask,box,scratch)}:{})};
  }
  function prepareTemplates(items,options={}){
    return items.map(item=>({id:item.id,...describe(item,undefined,options.detail!==false)}));
  }
  function matchDescriptor(candidate,templates){
    return rankDescriptor(candidate,templates,[]);
  }
  function rankDescriptor(candidate,templates,shortlist){
    if(!candidate?.count)return [];
    const cRows=candidate.rows,cWide=candidate.wide,cCount=candidate.count,cRatio=candidate.ratio,cFine=candidate.fine;
    let length=0;
    for(let idx=0;idx<templates.length;idx++){
      const t=templates[idx];
      if(!t.count)continue;
      const aspect=Math.abs(Math.log(cRatio/t.ratio));
      if(aspect>.38)continue;
      const tRows=t.rows,tWide=t.wide;
      let overlap=0,near1=0,near2=0;
      for(let i=0;i<SIZE;i++){const cr=cRows[i],tr=tRows[i];overlap+=pop(cr&tr);near1+=pop(cr&tWide[i]);near2+=pop(tr&cWide[i]);}
      const total=cCount+t.count;
      const coarse=.64*(2*overlap/total)+.36*((near1+near2)/total);
      // Fine similarity is at most one. References can add at most .06
      // and only when the native score reaches the reference gate.
      const maxNative=Math.max(0,.7*coarse+.3-.38*aspect);
      const maxScore=t.references&&maxNative>=.65?maxNative+.06:maxNative;
      // Reuse the inactive suffix from the previous box. Insert after equal
      // bounds to keep template order in the small native and reference pools.
      const item=shortlist[length]||{score:0,nativeScore:0};
      item.t=t;item.idx=idx;item.coarse=coarse;item.aspect=aspect;item.maxScore=maxScore;
      let at=length++;
      if(templates.length<=64){
        while(at>0&&shortlist[at-1].maxScore<maxScore){shortlist[at]=shortlist[at-1];at--;}
      }
      shortlist[at]=item;
    }
    if(templates.length>64){
      shortlist.length=length;
      shortlist.sort((a,b)=>b.maxScore-a.maxScore||a.idx-b.idx);
    }
    const top=[];
    for(let k=0;k<length;k++){
      const item=shortlist[k];
      if(top.length===5&&item.maxScore<top[4].score-1e-12)break;
      const t=item.t;
      // Fine wedges add detail, coarse shape stays dominant for noisy scans.
      const fine=cFine&&t.fine?fineScore(cFine,t.fine):item.coarse;
      const nativeScore=Math.max(0,.7*item.coarse+.3*fine-.38*item.aspect);
      let score=nativeScore;
      if(t.references&&nativeScore>=.65){
        const local=matchDescriptor(candidate,t.references);
        if(local.length>=2)score=Math.max(score,Math.min(nativeScore+.06,(local[0].score+local[1].score)/2));
      }
      let at=top.length;
      while(at>0&&(score>top[at-1].score||score===top[at-1].score&&item.idx<top[at-1].idx))at--;
      if(at<5){
        item.score=score;item.nativeScore=nativeScore;
        for(let i=Math.min(4,top.length);i>at;i--)top[i]=top[i-1];
        top[at]=item;
      }
    }
    // Only detached results may escape to the cut cache or caller.
    return top.map(({t,score,nativeScore})=>t.references?{id:t.id,score,nativeScore}:{id:t.id,score});
  }
  function rowBands(mask,oneLine=false,templates=[]){
    const box=bounds(mask);if(!box)return [];
    if(oneLine)return [box];
    // Small screenshots may have just one blank pixel between full text rows.
    // Keep those separators, then test disconnected strokes as a whole glyph;
    // a fixed three-pixel gap incorrectly merged neighbouring text rows.
    const raw=[];let start=-1;
    for(let y=box.y;y<=box.y+box.height;y++){
      let ink=0;if(y<box.y+box.height)for(let x=box.x;x<box.x+box.width;x++)ink+=mask.data[y*mask.width+x];
      if(ink){if(start<0)start=y;}
      else if(start>=0){raw.push(bounds(mask,box.x,start,box.x+box.width,y));start=-1;}
    }
    if(raw.length>800)throw Error('内容超过100行，请分段框选。');
    const scores=raw.map(b=>matchDescriptor(describe(mask,b),templates)[0]?.score||0),out=[];
    for(let i=0;i<raw.length;){
      let best=null,bestEnd=i,bestScore=0;
      for(let j=i+1;j<Math.min(raw.length,i+8);j++){
        const bottom=raw[j].y+raw[j].height,combined=bounds(mask,box.x,raw[i].y,box.x+box.width,bottom);
        if(combined.width>combined.height*1.9)continue;
        const gap=Math.max(...raw.slice(i+1,j+1).map((b,k)=>b.y-(raw[i+k].y+raw[i+k].height)));
        if(gap>=combined.height*.4)break;
        const score=matchDescriptor(describe(mask,combined),templates)[0]?.score||0;
        // No named letters or words: recombine only when the full pixel shape
        // has strong support, better than any fragment taken on its own.
        if(score>=.90&&score>=Math.max(...scores.slice(i,j+1))+.06&&score>bestScore){best=combined;bestEnd=j;bestScore=score;}
      }
      out.push(best||raw[i]);i=bestEnd+1;
    }
    return out.filter(b=>b.height>=5);
  }
  function atomsFor(mask,box,touching=false){
    const cols=[];
    for(let x=box.x;x<box.x+box.width;x++){let n=0;for(let y=box.y;y<box.y+box.height;y++)n+=mask.data[y*mask.width+x];cols.push(n);}
    // A bounded reference-cluster pass can test cuts absent from component
    // edges. Blank columns stay blank and every original ink column is covered.
    if(touching==='reference-grid'){
      const step=box.height>48?2:1,grid=[];
      for(let i=0;i<cols.length;i+=step){
        let first=i,last=Math.min(cols.length,i+step)-1;
        while(first<=last&&!cols[first])first++;while(last>=first&&!cols[last])last--;
        if(first<=last)grid.push({start:box.x+first,end:box.x+last+1});
      }
      return grid;
    }
    const atoms=[];let start=-1;
    for(let i=0;i<=cols.length;i++){
      if(cols[i]){if(start<0)start=i;}
      else if(start>=0){atoms.push({start:box.x+start,end:box.x+i});start=-1;}
    }
    // For a short disputed span, offer both ends of a flat valley. A thin
    // bridge has few shared rows. Strokes that exchange rows at a seam can
    // hide a boundary even when both columns contain plenty of ink.
    if(touching==='bridge-cuts'){
      const out=[];
      for(const a of atoms){
        let from=a.start;
        for(let x=a.start+1;x<a.end;x++){
          const i=x-box.x,left=cols[i-1],right=cols[i];
          const valley=left<right&&left<=cols[i-2]&&left<=box.height*.25||
            right<left&&right<=cols[i+1]&&right<=box.height*.25;
          let shared=0;
          for(let y=box.y;y<box.y+box.height;y++){
            const p=y*mask.width+x;
            shared+=mask.data[p-1]&mask.data[p];
          }
          if(valley||shared<=box.height*.05||Math.min(left,right)-shared>=box.height*.1){
            out.push({start:from,end:x});from=x;
          }
        }
        out.push({start:from,end:a.end});
      }
      return out;
    }
    // A scan may have touching glyphs. Weak column valleys provide extra cut sites.
    const split=[];
    for(const a of atoms){
      if(touching==='union-components'){
        const pts=new Set([a.start,a.end]);
        for(const [inset,minFrac,valley] of [[3,.18,.055],[1,.06,.25]]){
          let from=a.start;
          for(let x=a.start+inset;x<a.end-inset;x++){
            const i=x-box.x,n=cols[i];
            if(x-from>=box.height*minFrac&&n<=Math.max(1,box.height*valley)&&n<cols[i-1]&&n<=cols[i+1]){pts.add(x);from=x;}
          }
        }
        const sorted=[...pts].sort((p,q)=>p-q);
        for(let k=1;k<sorted.length;k++)split.push({start:sorted[k-1],end:sorted[k]});
        continue;
      }
      let from=a.start;
      const inset=touching?1:3;
      for(let x=a.start+inset;x<a.end-inset;x++){
        const i=x-box.x,n=cols[i];
        const valley=touching==='dense'?.5:touching?.25:.055;
        if(x-from>=box.height*(touching?.06:.18)&&n<=Math.max(1,box.height*valley)&&n<cols[i-1]&&n<=cols[i+1]){
          split.push({start:from,end:x});from=x;
        }
      }
      split.push({start:from,end:a.end});
    }
    if(touching!=='components'&&touching!=='union-components')return split;
    // Slanted, disconnected wedges can overlap in their horizontal projection.
    // Component edges offer cuts even when no blank column or valley exists.
    // They only add competing boundaries; every foreground pixel stays present.
    const cuts=componentCuts(mask,box),out=[];
    for(const atom of split){
      const points=[atom.start,...cuts.filter(x=>x>atom.start&&x<atom.end),atom.end];
      for(let i=1;i<points.length;i++)out.push({start:points[i-1],end:points[i]});
    }
    return out;
  }
  function componentCuts(mask,box,visit){
    const {width,height}=box,seen=new Uint8Array(width*height),qx=new Int32Array(width*height),qy=new Int32Array(width*height),cuts=new Set();
    const mw=mask.width,md=mask.data,bx=box.x,by=box.y;
    for(let sy=0;sy<height;sy++){
      const rowOff=(by+sy)*mw+bx,seenRow=sy*width;
      for(let sx=0;sx<width;sx++){
        const start=seenRow+sx;
        if(seen[start]||!md[rowOff+sx])continue;
        let head=0,tail=1,left=width,right=-1,top=height,bottom=-1;qx[0]=sx;qy[0]=sy;seen[start]=1;
        while(head<tail){
          const x=qx[head],y=qy[head++];
          if(x<left)left=x;if(x>right)right=x;if(y<top)top=y;if(y>bottom)bottom=y;
          const y0=y>0?y-1:0,y1=y+1<height?y+1:height-1,x0=x>0?x-1:0,x1=x+1<width?x+1:width-1;
          for(let yy=y0;yy<=y1;yy++){
            const mRow=(by+yy)*mw+bx,sRow=yy*width;
            for(let xx=x0;xx<=x1;xx++){
              const next=sRow+xx;
              if(!seen[next]&&md[mRow+xx]){seen[next]=1;qx[tail]=xx;qy[tail++]=yy;}
            }
          }
        }
        if(visit)visit(left,right,qx,qy,tail);
        else if(tail>=3&&bottom-top+1>=Math.max(3,height*.12)){cuts.add(bx+left);cuts.add(bx+right+1);}
      }
    }
    return [...cuts].sort((a,b)=>a-b);
  }
  function recognizeLine(mask,box,templates,touching=false,matchCache=null){
    const atoms=atomsFor(mask,box,touching),span=touching==='reference-grid'?Math.ceil(box.height*1.9/(box.height>48?2:1)):touching==='components'||touching==='union-components'?28:14;
    return matchAtoms(mask,box,templates,atoms,span,matchCache);
  }
  function matchAtoms(mask,box,templates,atoms,span,matchCache){
    const n=atoms.length;
    if(n>1400)throw Error('单行内容过多，请分段框选。');
    let minRatio=Infinity,maxRatio=0;
    for(let k=0;k<templates.length;k++){const t=templates[k];if(t.count){if(t.ratio<minRatio)minRatio=t.ratio;if(t.ratio>maxRatio)maxRatio=t.ratio;}}
    const loRatio=minRatio*Math.exp(-.381),hiRatio=maxRatio*Math.exp(.381);
    // Matching consumes the descriptor synchronously. Only ranked scores
    // escape this cut search, so each box can overwrite the same four arrays.
    const scratch={rows:new Uint32Array(SIZE),wide:new Uint32Array(SIZE),
      fineRows:new Uint32Array(128),fineWide:new Uint32Array(128)};
    const shortlist=[];
    const rank=box=>rankDescriptor(describeBox(mask,box,true,scratch),templates,shortlist);
    const atomBoxes=atoms.map(a=>bounds(mask,a.start,box.y,a.end,box.y+box.height));
    const costs=new Float64Array(n+1).fill(Infinity),back=Array(n+1),edges=[];costs[0]=0;
    for(let i=0;i<n;i++){
      if(!Number.isFinite(costs[i]))continue;
      let bLeft=Infinity,bTop=Infinity,bRight=-1,bBottom=-1;
      for(let j=i;j<Math.min(n,i+span);j++){
        if(j>i&&atoms[j].start-atoms[j-1].end>box.height*.4)break;
        const ab=atomBoxes[j];
        if(ab){
          if(ab.x<bLeft)bLeft=ab.x;if(ab.y<bTop)bTop=ab.y;
          const r=ab.x+ab.width-1,bt=ab.y+ab.height-1;
          if(r>bRight)bRight=r;if(bt>bBottom)bBottom=bt;
        }
        const x=atoms[i].start,width=atoms[j].end-x;
        const candidateBox=bRight<bLeft?null:{x:bLeft,y:bTop,width:bRight-bLeft+1,height:bBottom-bTop+1};
        if(width>box.height*1.9){
          // An isolated wide fragment is not a legal glyph, but must still
          // have an unknown edge. Otherwise one bad fragment aborts the line.
          if(j===i){
            const unknown=costs[i]+.65*width/box.height+.04;
            edges.push({from:i,to:i+1,cost:unknown-costs[i]});
            if(unknown<costs[i+1]){costs[i+1]=unknown;back[i+1]={previous:i,token:{box:candidateBox,candidates:[],id:null,score:0,certain:false,manual:false}};}
          }
          break;
        }
        if(!candidateBox)continue;
        const heightRatio=candidateBox.height/box.height,candRatio=candidateBox.width/candidateBox.height;
        let candidates=[];
        if(heightRatio>=.62&&candRatio>=loRatio&&candRatio<=hiRatio){
          if(matchCache){
            const key=candidateBox.x+','+candidateBox.y+','+candidateBox.width+','+candidateBox.height;
            candidates=matchCache.get(key);
            if(!candidates){candidates=rank(candidateBox);matchCache.set(key,candidates);}
          }else candidates=rank(candidateBox);
        }
        const best=candidates[0],score=best?.score||0;
        const weight=width/box.height;
        const cost=costs[i]+(1-score)*weight+.025;
        if(best)edges.push({from:i,to:j+1,cost:cost-costs[i]});
        if(best&&cost<costs[j+1]){
          costs[j+1]=cost;
          back[j+1]={previous:i,token:{box:candidateBox,candidates,id:best.id,score,
            certain:candidateBox.height>=30&&score>=.84&&score-(candidates[1]?.score||0)>=.035,manual:false}};
        }
        // Never drop unrecognized ink. At least one unknown item covers each atom.
        if(j===i){
          const unknown=costs[i]+.65*weight+.04;
          edges.push({from:i,to:i+1,cost:unknown-costs[i]});
          if(unknown<costs[i+1]){costs[i+1]=unknown;back[i+1]={previous:i,token:{box:candidateBox,candidates,id:null,score:0,certain:false,manual:false}};}
        }
      }
    }
    const suffix=new Float64Array(n+1).fill(Infinity),outgoing=Array.from({length:n},()=>[]);suffix[n]=0;
    let maxSpan=0;
    // Preserve edge order and arithmetic while avoiding a scan of every edge
    // at every node of the segmentation graph.
    for(const edge of edges){outgoing[edge.from].push(edge);if(edge.to-edge.from>maxSpan)maxSpan=edge.to-edge.from;}
    for(let i=n-1;i>=0;i--)for(const e of outgoing[i])suffix[i]=Math.min(suffix[i],e.cost+suffix[e.to]);

    const tokens=[];
    for(let at=n;at>0;){
      const step=back[at];if(!step)throw Error('无法切分这一行，请缩小框选区域。');
      // Nearly equivalent segmentation paths are uncertain even if one cropped
      // rectangle resembles a template. A character's boundary is evidence too.
      let margin=Infinity;
      const minFrom=Math.max(0,step.previous+1-maxSpan);
      for(let from=minFrom;from<at;from++){
        const list=outgoing[from];
        for(let k=0;k<list.length;k++){
          const e=list[k];
          if(e.to>step.previous&&(from!==step.previous||e.to!==at)){
            const m=costs[from]+e.cost+suffix[e.to]-costs[n];
            if(m<margin)margin=m;
          }
        }
      }
      step.token.segmentationMargin=margin;step.token.certain=step.token.certain&&margin>=.045;
      tokens.push(step.token);at=step.previous;
    }
    return tokens.reverse();
  }
  function hasWeakToken(tokens){return tokens.some(t=>!t.certain&&(!t.id||t.score<.72));}
  function localComponentImproved(before,after,box){
    const wholeBefore=imageEvidence({lines:[{box,tokens:before}]}),wholeAfter=imageEvidence({lines:[{box,tokens:after}]});
    if(wholeAfter<=wholeBefore+.004)return false;
    const entries=[...before.map(token=>({token,side:'before'})),...after.map(token=>({token,side:'after'}))]
      .sort((a,b)=>a.token.box.x-b.token.box.x),groups=[];
    for(const entry of entries){
      let group=groups[groups.length-1];
      if(!group||entry.token.box.x>=group.end){group={end:0,before:[],after:[]};groups.push(group);}
      group.end=Math.max(group.end,entry.token.box.x+entry.token.box.width);group[entry.side].push(entry.token);
    }
    let resolvedWeak=false;
    for(const group of groups){
      const b=group.before,a=group.after;
      if(b.length===a.length&&b.every((t,i)=>t.id===a[i].id&&overlap(t.box,a[i].box)>=.9))continue;
      if(!b.length||!a.length)return false;
      const gain=imageEvidence({lines:[{box,tokens:a}]})-imageEvidence({lines:[{box,tokens:b}]});
      if(gain<=0)return false;
      if(hasWeakToken(b)&&gain>=.015&&a.every(t=>t.id&&t.score>=.75))resolvedWeak=true;
    }
    return resolvedWeak;
  }
  async function recognizeMask(mask,templates,options,progress,bands=rowBands(mask,options.oneLine,templates)){
    if(bands.length>100)throw Error('内容超过100行，请分段框选。');
    const lines=[];let count=0;
    for(let i=0;i<bands.length;i++){
      if(options.cancelled?.())throw Error('已取消识别。');
      let rowCache=null;
      const getRowCache=()=>rowCache||(rowCache=new Map());
      let tokens=recognizeLine(mask,bands[i],templates,false,getRowCache()),segmentation;
      const box=bands[i],baseline={box,tokens};
      // Printed glyphs can touch through several dark pixels rather than
      // a one-pixel bridge. Offer additional local projection valleys, then
      // compare the complete row using the same image-only objective. Do not
      // force the new cuts, infer letters from words, or raise confidence.
      // Source height alone does not distinguish a clean glyph from a larger
      // scan with connected strokes. Gate on row evidence or a weak local token.
      if(options.detail!==false&&box.height>=16&&(imageEvidence({lines:[baseline]})<.86||hasWeakToken(baseline.tokens))){
        if(options.cancelled?.())throw Error('已取消识别。');
        try{
          const refined=recognizeLine(mask,box,templates,true,getRowCache());
          if(imageEvidence({lines:[{box,tokens:refined}]})>imageEvidence({lines:[baseline]})+.008){
            tokens=refined;
            for(const token of tokens){
              const peer=baseline.tokens.find(t=>t.id===token.id&&overlap(t.box,token.box)>=.85);
              token.certain=token.certain&&Boolean(peer?.certain);
            }
            segmentation={method:'touching-valleys',sourceHeight:box.height};
          }
        }catch(error){
          if(!/^(单行内容过多|无法切分这一行)/.test(error.message))throw error;
        }
      }
      // Wider foreground bridges can hide the actual boundary from the weak-
      // valley pass. Offer stronger valleys only for a still-poor, native-size
      // row, and retain them only when the full image objective improves.
      // These are alternative cuts, not extra ink, words or forced labels.
      if(options.detail!==false&&box.height>=40&&imageEvidence({lines:[{box,tokens}]})<.86){
        if(options.cancelled?.())throw Error('已取消识别。');
        try{
          const refined=recognizeLine(mask,box,templates,'dense',getRowCache());
          if(imageEvidence({lines:[{box,tokens:refined}]})>imageEvidence({lines:[{box,tokens}]})+.008){
            tokens=refined;
            for(const token of tokens){
              const peer=baseline.tokens.find(t=>t.id===token.id&&overlap(t.box,token.box)>=.85);
              token.certain=token.certain&&Boolean(peer?.certain);
            }
            segmentation={method:'dense-valleys',sourceHeight:box.height};
          }
        }catch(error){
          if(!/^(单行内容过多|无法切分这一行)/.test(error.message))throw error;
        }
      }
      // A mostly crisp native-size row can still contain one slanted pair whose
      // disconnected wedges overlap in horizontal projection. Union component
      // boundaries preserve all baseline cuts while resolving that local pair.
      if(options.detail!==false&&box.height>=40&&imageEvidence({lines:[{box,tokens}]})>=.86&&hasWeakToken(tokens)){
        if(options.cancelled?.())throw Error('已取消识别。');
        try{
          const refined=recognizeLine(mask,box,templates,'union-components',getRowCache());
          if(localComponentImproved(tokens,refined,box)){
            tokens=refined;
            for(const token of tokens){
              const peer=baseline.tokens.find(t=>t.id===token.id&&overlap(t.box,token.box)>=.85);
              token.certain=token.certain&&Boolean(peer?.certain);
            }
            segmentation={method:'component-cuts',sourceHeight:box.height};
          }
        }catch(error){
          if(!/^(单行内容过多|无法切分这一行)/.test(error.message))throw error;
        }
      }
      count+=tokens.length;
      if(count>1500)throw Error('内容超过1500个字形，请分段识别。');
      lines.push({box:bands[i],tokens,...(segmentation?{segmentation}:{})});progress({done:i+1,total:bands.length});
      await yieldSlice();
    }
    if(options.cancelled?.())throw Error('已取消识别。');
    return {lines,threshold:mask.threshold,polarity:mask.polarity,width:mask.width,height:mask.height,detail:options.detail!==false};
  }
  function overlap(a,b){
    const area=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
    return area/(a.width*a.height+b.width*b.height-area||1);
  }
  function imageEvidence(result){
    let sum=0,weight=0;
    for(const line of result.lines)for(const token of line.tokens){
      const w=token.box.width/line.box.height;sum+=token.score*w-.025;weight+=w;
    }
    return weight?sum/weight:0;
  }
  function hasSoftEdges(gray,width,box,threshold,polarity){
    const hist=new Uint32Array(256),split=polarity==='light'?254-threshold:threshold;
    for(let y=box.y;y<box.y+box.height;y++)for(let x=box.x;x<box.x+box.width;x++){
      const value=gray[y*width+x];hist[polarity==='light'?255-value:value]++;
    }
    let foreground=0,background=Math.min(255,split+1);
    for(let i=0;i<=split;i++)if(hist[i]>hist[foreground])foreground=i;
    for(let i=split+1;i<256;i++)if(hist[i]>hist[background])background=i;
    const contrast=background-foreground;if(contrast<40)return false;
    let ink=0,soft=0;
    for(let i=0;i<background-contrast*.05;i++){
      ink+=hist[i];if(i>foreground+contrast*.2&&i<background-contrast*.2)soft+=hist[i];
    }
    // Resampling already sharp binary edges invents intermediate shades and
    // may favor the wrong partition. Only use it with measured soft edges.
    return ink>0&&soft/ink>=.2;
  }
  function subpixelMask(gray,image,box,threshold,polarity){
    const scale=3,width=box.width*scale,height=box.height*scale,data=new Uint8Array(width*height);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const sx=box.x+(x+.5)/scale-.5,sy=box.y+(y+.5)/scale-.5,ix=Math.floor(sx),iy=Math.floor(sy),dx=sx-ix,dy=sy-iy;
      let value=0;
      for(let j=0;j<2;j++)for(let i=0;i<2;i++)value+=gray[Math.max(0,Math.min(image.height-1,iy+j))*image.width+Math.max(0,Math.min(image.width-1,ix+i))]*(i?dx:1-dx)*(j?dy:1-dy);
      value=Math.round(value);data[y*width+x]=Number(polarity==='light'?value>threshold:value<=threshold);
    }
    return {width,height,data,threshold,polarity};
  }
  function thinningThreshold(gray,width,box,threshold,polarity){
    const hist=new Uint32Array(256),split=polarity==='light'?254-threshold:threshold;
    for(let y=box.y;y<box.y+box.height;y++)for(let x=box.x;x<box.x+box.width;x++){
      const value=gray[y*width+x];hist[polarity==='light'?255-value:value]++;
    }
    // A printed background stripe may dominate the darkest histogram mode.
    // Use the dark foreground decile so that texture is not treated as ink.
    let total=0;for(let i=0;i<=split;i++)total+=hist[i];
    let foreground=0,cumulative=hist[0];while(foreground<split&&cumulative<total*.1)cumulative+=hist[++foreground];
    const value=Math.max(0,Math.round(split-(split-foreground)/12));
    return polarity==='light'?254-value:value;
  }
  async function refineSmallRows(image,gray,baseline,templates,thresholds,options,progress){
    const lines=[];let refined=0,count=0,cutRows=0,cutPixels=0;
    for(let row=0;row<baseline.lines.length;row++){
      if(options.cancelled?.())throw Error('已取消识别。');
      const original=baseline.lines[row],b=original.box;
      // Interpolation adds no information: it only provides fractional cut
      // sites for small, antialiased strokes. Keep very tiny rows unchanged.
      const x=Math.max(0,b.x-2),y=Math.max(0,b.y-2),region={x,y,width:Math.min(image.width,b.x+b.width+2)-x,height:Math.min(image.height,b.y+b.height+2)-y};
      let chosen=original,quality=imageEvidence({lines:[original]}),selectedThreshold=baseline.threshold;
      const passes=[original];
      const small=b.height>=30&&b.height<40&&region.width*region.height*9<=1200000;
      const thin=small?thinningThreshold(gray,image.width,b,baseline.threshold,baseline.polarity):baseline.threshold;
      const extra=small&&quality<.86&&cutRows<12&&
        cutPixels+region.width*region.height*9*(thresholds.length+2)<=6000000&&
        (hasSoftEdges(gray,image.width,b,baseline.threshold,baseline.polarity)||hasSoftEdges(gray,image.width,b,thin,baseline.polarity));
      // Soft small print can hide cuts even on the fractional sampling grid.
      // Compare bounded valley/component alternatives and a slightly thinner
      // threshold; sharp inputs and already-strong rows keep the old path.
      // Scores alone choose the row. No labels, words or supplied answers enter.
      if(extra){cutRows++;cutPixels+=region.width*region.height*9*(thresholds.length+2);}
      if(small&&(extra||hasSoftEdges(gray,image.width,b,baseline.threshold,baseline.polarity))){
        for(const threshold of [...new Set([baseline.threshold,...thresholds,...(extra&&Math.abs(thin-baseline.threshold)>=4?[thin]:[])])]){
          if(options.cancelled?.())throw Error('已取消识别。');
          const mask=subpixelMask(gray,image,region,threshold,baseline.polarity),bands=rowBands(mask,false,templates);
          if(bands.length!==1)continue;
          const mapBox=box=>{
            const left=Math.max(0,Math.floor(box.x/3+x)),top=Math.max(0,Math.floor(box.y/3+y));
            return {x:left,y:top,width:Math.min(image.width,Math.ceil((box.x+box.width)/3+x))-left,height:Math.min(image.height,Math.ceil((box.y+box.height)/3+y))-top};
          };
          if(overlap(mapBox(bands[0]),b)<.8)continue;
          let tokens,cutSearch=false;
          const rowCache=new Map();
          try{
            tokens=recognizeLine(mask,bands[0],templates,false,rowCache);
            if(extra&&imageEvidence({lines:[{box:bands[0],tokens}]})<.86){
              let best=imageEvidence({lines:[{box:bands[0],tokens}]});
              for(const mode of [true,'dense','components']){
                if(options.cancelled?.())throw Error('已取消识别。');
                const alternative=recognizeLine(mask,bands[0],templates,mode,rowCache),score=imageEvidence({lines:[{box:bands[0],tokens:alternative}]});
                if(score>best){tokens=alternative;best=score;cutSearch=true;}
              }
            }
          }
          catch(error){
            if(/^(单行内容过多|无法切分这一行)/.test(error.message))continue;
            throw error;
          }
          const pass={box:bands[0],tokens,...(cutSearch?{smallCutSearch:true}:{})};
          const evidence=imageEvidence({lines:[pass]});
          // Evaluate before rounding to source-pixel boxes. Rounding must not
          // become extra evidence for a wider or more fragmented candidate.
          pass.box=mapBox(pass.box);pass.tokens=tokens.map(t=>({...t,certain:t.certain&&t.box.height/3>=30,box:mapBox(t.box)}));passes.push(pass);
          if(evidence>quality+.008){chosen=pass;quality=evidence;selectedThreshold=threshold;}
          await yieldSlice();
        }
      }
      if(chosen!==original){
        refined++;
        for(const token of chosen.tokens){
          const peers=passes.filter(p=>p!==chosen).flatMap(p=>p.tokens).filter(t=>overlap(t.box,token.box)>=.7);
          token.samplingStable=peers.some(t=>t.id===token.id&&t.score>=.7&&(t.candidates[0]?.score||0)-(t.candidates[1]?.score||0)>=.035);
          // The original resolution gate still applies, never the enlarged
          // sampling grid. A new choice also needs another pass's support.
          token.certain=token.certain&&b.height>=30&&token.samplingStable;
          if(chosen.smallCutSearch)token.certain=token.certain&&original.tokens.some(t=>t.certain&&t.id===token.id&&overlap(t.box,token.box)>=.85);
        }
        chosen={...chosen,sampling:{scale:3,threshold:selectedThreshold,sourceHeight:b.height}};
      }
      lines.push(chosen);count+=chosen.tokens.length;
      if(count>1500)throw Error('内容超过1500个字形，请分段识别。');
      progress({done:row+1,total:baseline.lines.length,pass:2,stage:'small-rows'});
      await yieldSlice();
    }
    if(options.cancelled?.())throw Error('已取消识别。');
    return {...baseline,lines,samplingRefinement:{rows:refined,scale:3}};
  }
  function thresholdConsensus(chosen,passes){
    passes=passes.filter((p,i)=>Number.isFinite(p.threshold)&&passes.findIndex(q=>q.threshold===p.threshold)===i);
    if(passes.length<3)return chosen;
    const enclosing=items=>{
      const x=Math.min(...items.map(t=>t.box.x)),y=Math.min(...items.map(t=>t.box.y));
      return {x,y,width:Math.max(...items.map(t=>t.box.x+t.box.width))-x,height:Math.max(...items.map(t=>t.box.y+t.box.height))-y};
    };
    const signature=items=>JSON.stringify(items.map(t=>t.id));
    const quality=items=>items.reduce((s,t)=>s+t.score*t.box.width,0)/items.reduce((s,t)=>s+t.box.width,0);
    const lines=chosen.lines.map((line,row)=>{
      const tokens=[];let changes=0;
      for(let i=0;i<line.tokens.length;){
        let end=i;
        while(end<line.tokens.length&&line.tokens[end].segmentationMargin<.045)end++;
        if(end-i<2){tokens.push(line.tokens[i++]);continue;}
        if(end-i>6){tokens.push(...line.tokens.slice(i,end));i=end;continue;}
        const group=line.tokens.slice(i,end),box=enclosing(group),votes=new Map();
        for(const pass of passes){
          const items=(pass.lines[row]?.tokens||[]).filter(t=>t.box.x+t.box.width/2>=box.x&&t.box.x+t.box.width/2<box.x+box.width);
          if(!items.length||items.length>6||items.some(t=>!t.id||t.score<.7)||overlap(enclosing(items),box)<.9)continue;
          const key=signature(items);
          if(!votes.has(key))votes.set(key,[]);
          votes.get(key).push({items,threshold:pass.threshold});
        }
        const ordered=[...votes].sort((a,b)=>b[1].length-a[1].length),best=ordered[0],current=signature(group);
        // Similar strokes can admit competing cuts. Only a strict majority of
        // independently binarized images may replace an ambiguous small group.
        // IDs are opaque: no letters, words or expected passage are consulted.
        if(best&&best[0]!==current&&best[1].length>passes.length/2&&best[1].length>(votes.get(current)?.length||0)&&best[1].length>(ordered[1]?.[1].length||0)){
          const picked=best[1].reduce((a,b)=>quality(a.items)>quality(b.items)?a:b);
          if(quality(picked.items)>=quality(group)-.025){
            tokens.push(...picked.items.map(t=>({...t,certain:false,thresholdConsensus:{support:best[1].length,passes:passes.length,threshold:picked.threshold}})));
            changes++;i=end;continue;
          }
        }
        tokens.push(...group);i=end;
      }
      return changes?{...line,tokens,thresholdConsensus:{groups:changes}}:line;
    });
    // Mixing locally supported cuts must not bypass the document-size limit.
    return lines.reduce((n,l)=>n+l.tokens.length,0)<=1500?{...chosen,lines}:chosen;
  }
  function supportedPageChanges(original,tokens,box){
    // Compare connected horizontal regions, not an average across the page.
    // A better match elsewhere must not authorize an unrelated new partition
    // with no repeated-shape evidence of its own.
    const entries=[...original.map(token=>({token,side:'before'})),...tokens.map(token=>({token,side:'after'}))]
      .sort((a,b)=>a.token.box.x-b.token.box.x),groups=[];
    for(const entry of entries){
      let group=groups[groups.length-1];
      if(!group||entry.token.box.x>=group.end){group={end:0,before:[],after:[]};groups.push(group);}
      group.end=Math.max(group.end,entry.token.box.x+entry.token.box.width);group[entry.side].push(entry.token);
    }
    return groups.every(group=>{
      const before=group.before.sort((a,b)=>a.box.x-b.box.x),after=group.after.sort((a,b)=>a.box.x-b.box.x);
      if(before.length===after.length&&before.every((token,i)=>token.id===after[i].id))return true;
      if(!before.length||!after.length)return false;
      const width=after.reduce((sum,token)=>sum+token.box.width,0);
      const benefit=after.reduce((sum,token)=>{
        const native=token.candidates?.find(candidate=>candidate.id===token.id)?.nativeScore;
        return sum+(Number.isFinite(native)?Math.max(0,token.score-native):0)*token.box.width;
      },0);
      const qualityGain=imageEvidence({lines:[{box,tokens:after}]})-imageEvidence({lines:[{box,tokens:before}]});
      // A short, already-pending close partition can be resolved by independent
      // references when every replacement also has strong native-template
      // evidence. Confident old labels and ordinary changes keep the .008 gate.
      // nativeScore exists only for IDs with held-out cross-row references.
      const pendingPartition=before.length>=2&&before.length<=6&&after.length>=2&&after.length<=6&&
        before.every(token=>!token.certain&&Number.isFinite(token.segmentationMargin)&&token.segmentationMargin>=0&&token.segmentationMargin<.045);
      const nativeLabels=after.every(token=>{
          const first=token.candidates?.[0];
          return first?.id===token.id&&Number.isFinite(first.nativeScore)&&first.nativeScore>=.84&&first.score-(token.candidates?.[1]?.score||0)>=.035;
        });
      const nativeTie=pendingPartition&&nativeLabels&&before.every(token=>token.segmentationMargin<.01);
      // Strong held-out support may settle other still-pending partitions, but
      // never excuse a worse local image objective or a confirmed old boundary.
      const strongTie=pendingPartition&&nativeLabels&&benefit/width>.02&&qualityGain>0;
      return benefit/width>.005&&(qualityGain>.008||nativeTie&&qualityGain>.002||strongTie);
    });
  }
  function referenceGridSupported(before,native,after,adapted,box){
    const adaptedById=adapted instanceof Map?adapted:new Map(adapted.map(t=>[t.id,t]));
    const maxWidth=Math.max(160,Math.round(box.height*4));
    if(box.height<40||box.height>96||box.width>maxWidth||before.length<2||before.length>6||after.length<2||after.length>6||
      before.some(t=>!t.id||t.manual||t.box.height<30||adaptedById.get(t.id)?.references))return false;
    // The finer native search must reproduce the original reading while proving
    // its boundaries are near a rival. Old confidence based on missing cut sites
    // is not sufficient to mark the recovered reading as confirmed.
    if(native.length!==before.length||native.some((t,i)=>t.id!==before[i].id||overlap(t.box,before[i].box)<.85||
      !Number.isFinite(t.segmentationMargin)||t.segmentationMargin<0||t.segmentationMargin>=.01))return false;
    if(after.length===before.length&&after.every((t,i)=>t.id===before[i].id))return false;
    if(after.some(t=>{
      const first=t.candidates?.[0],nativeScore=first?.nativeScore??first?.score;
      return first?.id!==t.id||!Number.isFinite(nativeScore)||nativeScore<.84||first.score-(t.candidates?.[1]?.score||0)<.035;
    }))return false;
    const supported=new Set(after.filter(t=>adaptedById.get(t.id)?.references).map(t=>t.id));
    if(supported.size<2||!after.some(t=>Number.isFinite(t.candidates[0].nativeScore)&&t.score-t.candidates[0].nativeScore>=.015))return false;
    return imageEvidence({lines:[{box,tokens:after}]})>imageEvidence({lines:[{box,tokens:before}]});
  }
  function contestedGridSupported(before,native,after,adaptedById,box){
    const maxWidth=Math.max(160,Math.round(box.height*4));
    if(box.height<40||box.height>96||box.width>maxWidth||before.length<2||before.length>6||after.length<2||after.length>6||
      before.some(t=>!t.id||t.manual||t.box.height<30||adaptedById.get(t.id)?.references))return false;
    const contested=native.length!==before.length||native.some((t,i)=>t.id!==before[i].id||overlap(t.box,before[i].box)<.85||
      !Number.isFinite(t.segmentationMargin)||t.segmentationMargin<0||t.segmentationMargin<.045);
    if(!contested)return false;
    if(after.length===before.length&&after.every((t,i)=>t.id===before[i].id))return false;
    if(after.some(t=>{
      const first=t.candidates?.[0],nativeScore=first?.nativeScore??first?.score;
      return !t.id||first?.id!==t.id||!Number.isFinite(nativeScore)||nativeScore<.86||first.score-(t.candidates?.[1]?.score||0)<.05;
    }))return false;
    const supported=new Set(after.filter(t=>adaptedById.get(t.id)?.references).map(t=>t.id));
    if(supported.size<2||!after.some(t=>Number.isFinite(t.candidates[0].nativeScore)&&t.score-t.candidates[0].nativeScore>=.02))return false;
    const evAfter=imageEvidence({lines:[{box,tokens:after}]});
    return evAfter>imageEvidence({lines:[{box,tokens:before}]})+.008&&evAfter>imageEvidence({lines:[{box,tokens:native}]});
  }
  function refineReferenceClusters(mask,line,adapted,templates,options,budget,adaptedById){
    let tokens=line.tokens,regions=0;
    if(line.box.height<40||line.box.height>96||!budget.remaining)return {tokens,regions};
    const byId=adaptedById||new Map(adapted.map(t=>[t.id,t]));
    const maxWidth=Math.max(160,Math.round(line.box.height*4));
    const runs=[];
    for(let i=0;i<tokens.length;){
      if(byId.get(tokens[i].id)?.references){i++;continue;}
      const from=i;while(i<tokens.length&&!byId.get(tokens[i].id)?.references)i++;
      if(i-from>=2&&i-from<=6)runs.push({from,to:i});
    }
    for(const {from,to}of runs.reverse()){
      if(options.cancelled?.())throw Error('已取消识别。');
      if(!budget.remaining)break;
      const before=tokens.slice(from,to),x=before[0].box.x,end=before.at(-1).box.x+before.at(-1).box.width;
      if(end-x>maxWidth||before.some(t=>!t.id||t.manual||t.box.height<30))continue;
      const box={x,y:line.box.y,width:end-x,height:line.box.height};budget.remaining--;
      const native=recognizeLine(mask,box,templates,'reference-grid');
      const nativeTight=native.length===before.length&&native.every((t,i)=>t.id===before[i].id&&overlap(t.box,before[i].box)>=.85&&
        Number.isFinite(t.segmentationMargin)&&t.segmentationMargin>=0&&t.segmentationMargin<.01);
      const nativeContested=!nativeTight&&(native.length!==before.length||native.some((t,i)=>t.id!==before[i].id||overlap(t.box,before[i].box)<.85||
        !Number.isFinite(t.segmentationMargin)||t.segmentationMargin<0||t.segmentationMargin<.045));
      if(!nativeTight&&!nativeContested)continue;
      const after=recognizeLine(mask,box,adapted,'reference-grid');
      const rescored=before.map(t=>{const ref=byId.get(t.id);return {...t,score:ref?matchDescriptor(describe(mask,t.box),[ref])[0]?.score||0:0};});
      if(nativeTight?!referenceGridSupported(rescored,native,after,byId,box):!contestedGridSupported(rescored,native,after,byId,box))continue;
      for(const token of after)token.certain=false;
      tokens=[...tokens.slice(0,from),...after,...tokens.slice(to)];regions++;
    }
    return {tokens,regions};
  }
  async function refineRepeatedGlyphs(image,baseline,templates,options,progress,grayData){
    if(baseline.lines.length<3)return baseline;
    const mask=grayData?binarizeGray(grayData.gray,grayData.hist,image.width,image.height,{threshold:baseline.threshold,polarity:baseline.polarity}):binarize(image,{threshold:baseline.threshold,polarity:baseline.polarity}),byId=new Map();
    const median=values=>{const a=values.sort((a,b)=>a-b),n=a.length;return n%2?a[(n-1)/2]:(a[n/2-1]+a[n/2])/2;};
    // References are frozen before this pass. Only independently confident,
    // size-consistent repetitions may support another row; no iterative learning.
    baseline.lines.forEach((line,row)=>{if(options.cancelled?.())throw Error('已取消识别。');line.tokens.forEach(token=>{
      if(!token.certain||token.score<.84||token.box.height<30)return;
      const descriptor=describe(mask,token.box),ranked=matchDescriptor(descriptor,templates);
      if(ranked[0]?.id!==token.id||ranked[0].score<.84||ranked[0].score-(ranked[1]?.score||0)<.035)return;
      if(!byId.has(token.id))byId.set(token.id,[]);
      byId.get(token.id).push({row,box:token.box,score:ranked[0].score,descriptor});
    });});
    if([...byId.values()].filter(items=>items.length>=3).length<3)return baseline;
    const lines=[],gridBudget={remaining:8};let changed=0,count=0;
    for(let row=0;row<baseline.lines.length;row++){
      if(options.cancelled?.())throw Error('已取消识别。');
      const line=baseline.lines[row];let selected=line;
      // Small print still has useful independently confirmed repetitions.
      // Use the original 30-pixel confidence floor, never an enlarged sampling
      // height. All cross-row, native-match and local-change gates still apply;
      // newly recovered boundaries remain pending rather than self-confirmed.
      if(line.box.height>=30&&(!line.sampling||line.sampling.sourceHeight>=30)){
        let supported=0;
        const adapted=templates.map(template=>{
          const pool=(byId.get(template.id)||[]).filter(item=>item.row!==row);
          if(pool.length<3||new Set(pool.map(item=>item.row)).size<2)return template;
          const width=median(pool.map(item=>item.box.width)),height=median(pool.map(item=>item.box.height));
          const peers=pool.filter(item=>Math.abs(Math.log(item.box.width/width))<=.12&&Math.abs(Math.log(item.box.height/height))<=.12);
          if(peers.length<3||new Set(peers.map(item=>item.row)).size<2)return template;
          supported++;
          // Keep a bounded variety of accepted shapes, not just a handful of
          // near-perfect native matches: print variation is what this pass adds.
          return {...template,references:peers.sort((a,b)=>b.score-a.score).slice(0,16).map(item=>({id:template.id,...item.descriptor}))};
        });
        if(supported>=3){
          const adaptedById=new Map(adapted.map(t=>[t.id,t]));
          try{
            const tokens=recognizeLine(mask,line.box,adapted,'components');
            const differs=tokens.length!==line.tokens.length||tokens.some((token,i)=>token.id!==line.tokens[i]?.id);
            // Only a changed segmentation needs comparison with the original.
            const rescored=differs&&line.tokens.map(token=>{
              if(!token.id)return token;
              const template=adaptedById.get(token.id);
              const score=matchDescriptor(describe(mask,token.box),[template])[0]?.score||0;
              return {...token,score};
            });
            // Local evidence gates already require a meaningful gain in every
            // changed region. A fixed whole-row gain dilutes that evidence as
            // more unchanged glyphs are added; only require no regression here.
            if(differs&&supportedPageChanges(rescored,tokens,line.box)&&imageEvidence({lines:[{box:line.box,tokens}]})>imageEvidence({lines:[{box:line.box,tokens:rescored}]})){
              for(const token of tokens){
                const peer=line.tokens.find(t=>t.id===token.id&&overlap(t.box,token.box)>=.85);
                token.certain=token.certain&&Boolean(peer?.certain);
              }
              selected={...line,tokens,pageMatching:{method:'repeated-glyphs',referenceIds:supported}};changed++;
            }
          }catch(error){
            if(!/^(单行内容过多|无法切分这一行)/.test(error.message))throw error;
          }
          const finer=refineReferenceClusters(mask,selected,adapted,templates,options,gridBudget,adaptedById);
          if(finer.regions){
            if(selected===line)changed++;
            selected={...selected,tokens:finer.tokens,pageMatching:{method:'repeated-glyphs',referenceIds:supported,gridRegions:finer.regions}};
          }
        }
      }
      lines.push(selected);count+=selected.tokens.length;
      progress({done:row+1,total:baseline.lines.length,pass:4,stage:'repeated'});
      await yieldSlice();
    }
    if(options.cancelled?.())throw Error('已取消识别。');
    return changed&&count<=1500?{...baseline,lines,pageRefinement:{rows:changed}}:baseline;
  }
  function fixedHeightEvidence(tokens,height){
    let sum=0,weight=0;
    for(const token of tokens){const w=token.box.width/height;sum+=token.score*w-.025;weight+=w;}
    return weight?sum/weight:0;
  }
  function rowFencedHysteresis(gray,width,b,coreTh,tailTh,polarity,out,q){
    const height=gray.length/width,light=polarity==='light';
    const isCore=v=>light?v>coreTh:v<=coreTh,isWeak=v=>light?v>tailTh:v<=tailTh;
    out.fill(0,0,gray.length);
    let head=0,tail=0,edge=light?-1:256;
    for(let y=0;y<height;y++){
      const row=y*width;
      for(let x=b.x;x<b.x+b.width;x++){const idx=row+x;if(isCore(gray[idx])){out[idx]=1;q[tail++]=idx;}}
    }
    while(head<tail){
      const idx=q[head++],x=idx%width,y=(idx/width)|0;
      const yy0=y>0?y-1:0,yy1=y+1<height?y+1:height-1,xx0=x>0?x-1:0,xx1=x+1<width?x+1:width-1;
      for(let yy=yy0;yy<=yy1;yy++){
        const row=yy*width;
        for(let xx=xx0;xx<=xx1;xx++){
          const ni=row+xx;
          if(out[ni])continue;
          const v=gray[ni];
          if(isWeak(v)){out[ni]=1;q[tail++]=ni;}
          else if(light?v>edge:v<edge)edge=v;
        }
      }
    }
    return {width,height,data:out,threshold:coreTh,polarity,edge};
  }
  async function refineFadedRows(gray,image,baseline,chosen,templates,background,options,progress){
    if(options.threshold!=null||options.detail===false||imageEvidence(chosen)>=.78||!chosen.lines.some(l=>l.box.height>=40))return chosen;
    const dark=baseline.polarity==='dark',span=background-baseline.threshold;
    if(Math.abs(span)<18)return chosen;
    const margin=dark?-10:10;
    const tailThresholds=[...new Set([1/3,1/2].map(f=>{
      const t=Math.max(0,Math.min(254,Math.round(baseline.threshold+span*f)));
      return dark?Math.min(t,background+margin):Math.max(t,background+margin);
    }))].filter(t=>Math.abs(t-baseline.threshold)>=4);
    if(!tailThresholds.length)return chosen;
    const baseBands=baseline.lines.map(l=>l.box);
    // Fences are disjoint. Visit the full width, but only keep one band at
    // a time. Each pixel is marked on enqueue, so it enters the queue once.
    const fences=baseBands.map((b,i)=>{
      const start=i===0?Math.max(0,b.y-6):Math.floor((baseBands[i-1].y+baseBands[i-1].height+b.y)/2);
      const end=i===baseBands.length-1?Math.min(image.height,b.y+b.height+7):Math.floor((b.y+b.height+baseBands[i+1].y)/2);
      return {start,end};
    });
    const capacity=image.width*Math.max(...fences.map(f=>f.end-f.start));
    const out=new Uint8Array(capacity),queue=new Int32Array(capacity);
    const lines=[];let changed=0,count=0;
    for(let row=0;row<chosen.lines.length;row++){
      if(options.cancelled?.())throw Error('已取消识别。');
      const current=chosen.lines[row],baseH=baseline.lines[row]?.box.height||current.box.height;
      let selected=current,bestEv=fixedHeightEvidence(current.tokens,baseH);
      if(baseH>=40){
        const {start,end}=fences[row],band=gray.subarray(start*image.width,end*image.width);
        // Fixed seeds and fence: any new path must cross a rejected neighbor
        // of the previous flood. Keep the first tail on an identical mask.
        let edge;
        for(const tailTh of tailThresholds){
          if(edge!==undefined&&(dark?edge>tailTh:edge<=tailTh))continue;
          const mask=rowFencedHysteresis(band,image.width,baseBands[row],baseline.threshold,tailTh,baseline.polarity,out,queue);
          edge=mask.edge;
          const local=bounds(mask);
          if(!local||local.height<40)continue;
          const candBox={...local,y:local.y+start};
          if(overlap(candBox,current.box)<.7)continue;
          const rowCache=new Map();
          let candTokens;
          try{
            candTokens=recognizeLine(mask,local,templates,false,rowCache);
            let candEv=fixedHeightEvidence(candTokens,baseH);
            if(candEv<.86){
              for(const mode of [true,'dense']){
                const alt=recognizeLine(mask,local,templates,mode,rowCache),altEv=fixedHeightEvidence(alt,baseH);
                if(altEv>candEv+.008){candTokens=alt;candEv=altEv;}
              }
            }
            if(candEv>bestEv+.008){
              const safeTokens=candTokens.map(t=>{
                const box={...t.box,y:t.box.y+start};
                const peer=current.tokens.find(p=>p.certain&&p.id===t.id&&overlap(p.box,box)>=.85);
                return {...t,box,certain:t.certain&&Boolean(peer)};
              });
              selected={...current,box:candBox,tokens:safeTokens,hysteresis:{core:baseline.threshold,tail:tailTh}};
              bestEv=candEv;
            }
          }catch(error){
            if(!/^(单行内容过多|无法切分这一行)/.test(error.message))throw error;
          }
        }
      }
      if(selected!==current)changed++;
      lines.push(selected);count+=selected.tokens.length;
      progress({done:row+1,total:chosen.lines.length,pass:5,stage:'faded'});
      await yieldSlice(row===0||row===chosen.lines.length-1);
      if(count>1500)break;
    }
    if(options.cancelled?.())throw Error('已取消识别。');
    return changed&&count<=1500?{...chosen,lines,fadedRefinement:{rows:changed}}:chosen;
  }
  async function recognizeRaster(image,templateMasks,options={},progress=()=>{},shared=null){
    const grayData=grayImage(image),{gray,hist}=grayData;
    const mask=binarizeGray(gray,hist,image.width,image.height,options),templates=prepareTemplates(templateMasks,options);
    if(shared){shared.grayData=grayData;shared.templates=templates;}
    const baseline=await recognizeMask(mask,templates,options,p=>progress({...p,pass:1,stage:'baseline'}));
    // A manual threshold is authoritative. Keep the coarse comparison as an
    // explicit single-pass fallback; only automatic fine comparison sweeps.
    if(options.threshold!=null||options.detail===false||!baseline.lines.length)return baseline;
    const dark=mask.polarity==='dark';
    let background=mask.threshold;
    for(let v=dark?mask.threshold+1:0;v<(dark?256:mask.threshold);v++)if(hist[v]>hist[background])background=v;
    // Search only part of the gap toward the background peak: recovering faint
    // tips must not flood paper texture or join adjacent rows. No image IDs,
    // letters, word counts or expected text participate in this decision.
    const thresholds=[...new Set([1/6,1/3].map(f=>Math.max(0,Math.min(254,Math.round(mask.threshold+(background-mask.threshold)*f)))))].filter(t=>Math.abs(t-mask.threshold)>=4);
    if(baseline.lines.every(l=>l.box.height<40)){
      const refined=await refineSmallRows(image,gray,baseline,templates,thresholds,options,progress);
      // A small page can also supply independent native-resolution references.
      // Sub-30-pixel rows cannot supply confident references or be recovered by
      // this pass; interpolation never changes their original resolution gate.
      return baseline.lines.filter(l=>l.box.height>=30).length>=3?refineRepeatedGlyphs(image,refined,templates,options,progress,grayData):refined;
    }
    // At fixed polarity threshold masks are nested, so equal ink counts
    // imply equal pixels. As in binarizeGray, all-ink masks become blank.
    function inkCount(threshold){
      let count=0;
      for(let v=0;v<=threshold;v++)count+=hist[v];
      if(mask.polarity==='light')count=gray.length-count;
      return count===gray.length?0:count;
    }
    const passes=[baseline];let previousCount=inkCount(mask.threshold);
    for(const [idx,threshold] of thresholds.entries()){
      if(options.cancelled?.())throw Error('已取消识别。');
      const count=inkCount(threshold);
      if(count===previousCount)continue;
      previousCount=count;
      const variant=binarizeGray(gray,hist,image.width,image.height,{threshold,polarity:mask.polarity});
      let result;
      try{
        const bands=rowBands(variant,options.oneLine,templates);
        if(bands.length!==baseline.lines.length||bands.some((b,i)=>overlap(b,baseline.lines[i].box)<.8))continue;
        result=await recognizeMask(variant,templates,options,p=>progress({...p,pass:passes.length+1,stage:'threshold',passIndex:idx+1,passTotal:thresholds.length}),bands);
      }
      catch(error){
        if(options.cancelled?.())throw error;
        // A more permissive threshold can expose paper texture. Keep the
        // successful baseline instead of failing a previously readable page.
        if(/^(内容超过|单行内容过多|无法切分这一行)/.test(error.message))continue;
        throw error;
      }
      // Avoid taking a high average score caused by missing or merged rows.
      if(result.lines.length===baseline.lines.length&&result.lines.every((l,i)=>overlap(l.box,baseline.lines[i].box)>=.8))passes.push(result);
    }
    let chosen=baseline,quality=imageEvidence(baseline);
    for(const pass of passes.slice(1)){
      const score=imageEvidence(pass);
      if(score>quality+.008){chosen=pass;quality=score;}
    }
    if(chosen!==baseline){
      for(let row=0;row<chosen.lines.length;row++)for(const token of chosen.lines[row].tokens){
        const peers=passes.filter(p=>p!==chosen).flatMap(p=>p.lines[row].tokens).filter(t=>overlap(t.box,token.box)>=.7);
        // New automatic output needs independent threshold support, in addition
        // to unchanged pixel/runner-up/boundary/resolution confidence gates.
        token.thresholdStable=peers.some(t=>t.id===token.id&&t.score>=.7&&(t.candidates[0]?.score||0)-(t.candidates[1]?.score||0)>=.035);
        token.certain=token.certain&&token.thresholdStable;
      }
    }
    chosen=thresholdConsensus(chosen,passes);
    const result={...chosen,thresholdSearch:{baseline:baseline.threshold,selected:chosen.threshold,passes:passes.map(p=>({threshold:p.threshold,evidence:imageEvidence(p)}))}};
    const repeated=await refineRepeatedGlyphs(image,result,templates,options,progress,grayData);
    return refineFadedRows(gray,image,baseline,repeated,templates,background,options,progress);
  }
  function prepareVectorProfile(profile,ids){
    if(profile?.encoding==='deflate-rows-v1'){
      if(!Compact?.unpackVectorProfile)throw Error('矢量辅助模板解压组件缺失。');
      profile=Compact.unpackVectorProfile(profile);
    }
    if(!profile||profile.version!==1||!Array.isArray(profile.variants)||profile.variants.length>1024)throw Error('矢量辅助模板格式不支持。');
    const allowed=new Set(ids),groups=new Map(),seen=new Set();
    function descriptor(value,size){
      const countLimit=size===SIZE?1024:4096,length=size===SIZE?32:128;
      if(!value||!Number.isInteger(value.count)||value.count<1||value.count>countLimit)throw Error('矢量辅助模板像素计数无效。');
      const arrays={};
      for(const key of ['rows','wide']){
        const input=value[key];
        if(!(Array.isArray(input)||input instanceof Uint32Array)||input.length!==length||!Array.from(input).every(v=>Number.isInteger(v)&&v>=0&&v<=0xffffffff))throw Error('矢量辅助模板形状无效。');
        arrays[key]=Uint32Array.from(input);
      }
      if(arrays.rows.reduce((n,r)=>n+pop(r),0)!==value.count)throw Error('矢量辅助模板像素计数不一致。');
      return {...arrays,count:value.count};
    }
    for(const entry of profile.variants){
      if(typeof entry?.id!=='string'||!allowed.has(entry.id)||!Number.isFinite(entry.targetHeight)||entry.targetHeight<8||entry.targetHeight>512||!Number.isFinite(entry.ratio)||entry.ratio<=0||entry.ratio>4)throw Error('矢量辅助模板尺寸或字形标识无效。');
      const key=JSON.stringify([entry.id,entry.targetHeight]);if(seen.has(key))throw Error('矢量辅助模板包含重复分辨率。');seen.add(key);
      const template={id:entry.id,targetHeight:entry.targetHeight,ratio:entry.ratio,...descriptor(entry,SIZE),fine:descriptor(entry.fine,64)};
      if(!groups.has(entry.id))groups.set(entry.id,[]);groups.get(entry.id).push(template);
    }
    for(const variants of groups.values())variants.sort((a,b)=>a.targetHeight-b.targetHeight);
    return groups;
  }
  function vectorWinner(candidate,native,current,height,profile){
    // The primary recognizer may have used a better threshold or page-local
    // references. Do not undo that result when these plain source pixels
    // disagree, or when the native candidate already has a clear margin.
    if(native[0]?.id!==current||native[0].score<.72||native[0].score-(native[1]?.score||0)>=.035)return null;
    const contenders=native.filter(c=>native[0].score-c.score<=.025);
    if(contenders.some(c=>(profile.get(c.id)?.length||0)<2))return null;
    const ranked=contenders.map(c=>{
      const variants=profile.get(c.id)||[];if(variants.length<2)return {id:c.id,score:0,nativeScore:c.score};
      let at=0;for(let i=1;i<variants.length;i++)if(Math.abs(variants[i].targetHeight-height)<Math.abs(variants[at].targetHeight-height))at=i;
      const neighbor=at===0?1:at===variants.length-1?at-1:Math.abs(variants[at-1].targetHeight-height)<=Math.abs(variants[at+1].targetHeight-height)?at-1:at+1;
      const scores=[variants[at],variants[neighbor]].map(t=>matchDescriptor(candidate,[t])[0]?.score||0);
      return {id:c.id,score:Math.min(...scores),nativeScore:c.score};
    }).sort((a,b)=>b.score-a.score);
    // Require both raster resolutions, not the best of many noisy votes.
    return ranked.length>=2&&ranked[0].score>=.94&&ranked[0].score-ranked[1].score>=.06?ranked[0]:null;
  }
  // A faint tip can disappear from the tight bounds, stretching the remaining
  // strokes into a convincing but narrower rival. Compare both kinds of errors
  // outside the existing one-cell allowance on the fine grid.
  function strokeErrors(observed,expected){
    if(!observed?.count||!expected?.count)return null;
    let extra=0,missing=0;
    for(let i=0;i<observed.rows.length;i++){
      extra+=pop(observed.rows[i]&~expected.wide[i]);
      missing+=pop(expected.rows[i]&~observed.wide[i]);
    }
    return {extra:extra/observed.count,missing:missing/expected.count};
  }
  function improvesStrokes(prior,err){
    return prior&&err&&err.extra<=prior.extra*.5&&err.missing<=prior.missing&&err.extra+err.missing<=.10&&
      prior.extra+prior.missing-err.extra-err.missing>=.06;
  }
  async function reviewSoftWidths(result,gray,templates,options){
    const byId=new Map(templates.map(t=>[t.id,t])),light=result.polarity==='light';
    // Sample only the actual source rectangle, including any faint ink outside
    // the tight box. The probe never borrows pixels from a neighbouring token.
    function sample(x,y,width,height,threshold){
      const data=new Uint8Array(width*height);
      for(let row=0,k=0;row<height;row++){
        const offset=(y+row)*result.width+x;
        for(let col=0;col<width;col++){
          const v=gray[offset+col];
          data[k++]=Number(light?v>threshold:v<=threshold);
        }
      }
      return describe({width,height,data},{x:0,y:0,width,height});
    }
    function alternative(tokens,i,threshold,core){
      const token=tokens[i],{box:b,candidates}=token;
      if(!token.id||token.manual||token.thresholdConsensus||b.height<30||b.height>96||
        token.segmentationMargin<.045||candidates.length<2||token.score-candidates[1].score<.035||token.score>.94)return;
      const prev=tokens[i-1]?.box,left=prev?prev.x+prev.width:0,right=tokens[i+1]?.box.x??result.width;
      let prior,winner;
      for(const c of candidates.slice(1)){
        // Restore the template aspect at the measured height, anchoring either
        // side. Never move a cut or assume that off-image pixels are white.
        const t=byId.get(c.id),width=Math.round(t.ratio*b.height),delta=width-b.width;
        if(delta<.1*b.height||delta>.4*b.height)continue;
        for(const x of [b.x,b.x-delta]){
          if(x<left||x+width>right)continue;
          if(!prior){
            if(!hasSoftEdges(gray,result.width,b,threshold,result.polarity))return;
            prior=strokeErrors(sample(b.x,b.y,b.width,b.height,threshold).fine,byId.get(token.id).fine);
            if(!prior)return;
          }
          const probe=sample(x,b.y,width,b.height,threshold),err=strokeErrors(probe.fine,t.fine);
          // Explain at least half the stray ink without adding missing strokes.
          if(!improvesStrokes(prior,err))continue;
          const supports=d=>{
            const [first,second]=matchDescriptor(d,templates);
            return second&&first.id===c.id&&first.score>=Math.max(.84,token.score+.06)&&first.score-second.score>=.06;
          };
          if(!supports(probe)||!supports(sample(x,b.y,width,b.height,core)))continue;
          if(winner&&winner!==c)return;
          winner=c;
        }
      }
      return winner;
    }
    for(const line of result.lines){
      const threshold=line.sampling?.threshold??result.threshold,core=threshold+(light?8:-8);
      if(core<0||core>254||line.hysteresis||line.pageMatching)continue;
      for(let i=0;i<line.tokens.length;i++){
        if(i%64===0){
          await yieldSlice();
          if(options.cancelled?.())throw Error('已取消识别。');
        }
        const winner=alternative(line.tokens,i,threshold,core);
        if(!winner)continue;
        // The probe changes only the suggested reading. Keep the source box
        // and scores, and discard evidence that supported the previous ID.
        const {samplingStable,thresholdStable,...token}=line.tokens[i];
        line.tokens[i]={...token,id:winner.id,score:winner.score,certain:false,
          candidates:[winner,...token.candidates.filter(c=>c!==winner)]};
      }
    }
  }
  // A faint right tip can bias the tight width even on an otherwise sharp row.
  // Only revisit a stable but weak match, never move a cut or promote confidence.
  function projectedTip(line,i,gray,mask,templates,profile,observed,native){
    const token=line.tokens[i],{box:b,candidates}=token,h=line.box.height;
    if(h>=40||b.y!==line.box.y||h-b.height>1||line.segmentation||line.sampling||line.pageMatching||line.hysteresis||
       token.thresholdConsensus||token.thresholdStable!==undefined||token.segmentationMargin<.045||
       token.score<.72||token.score>=.84||candidates.length<2||token.score-candidates[1].score<.035||
       candidates[1].score===candidates[2]?.score)return;
    const next=candidates[1],target=templates.find(t=>t.id===next.id);
    const width=Math.round(target.ratio*b.height),right=line.tokens[i+1]?.box.x??mask.width;
    if(width-b.width<.1*b.height||width-b.width>.4*b.height||b.x+width>right)return;
    if(native.length!==candidates.length||native.some((c,j)=>c.id!==candidates[j].id)||
       native[0].id!==token.id||native[0].score<.72||native[0].score-native[1].score<.035)return;
    const probe=describe(mask,{...b,width}),[first,second]=matchDescriptor(probe,templates);
    if(!second||first.id!==next.id||first.score<Math.max(.84,token.score+.06)||first.score-second.score<.06)return;
    const prior=strokeErrors(observed.fine,templates.find(t=>t.id===token.id).fine),err=strokeErrors(probe.fine,target.fine);
    if(!improvesStrokes(prior,err))return;

    // Use the two finest vector rasters before low-resolution aliasing.
    // All rivals must fit on the same source patch, clear of adjacent ink.
    const pairs=candidates.map(c=>profile.get(c.id)?.slice(-2));
    if(pairs.some(p=>p?.length!==2||p[0].targetHeight<64||p.some((t,j)=>t.targetHeight!==pairs[0][j].targetHeight)))return;
    const span=Math.max(width,...pairs.flat().map(t=>Math.round(t.ratio*h)));
    if(b.x+span>right||span>1.9*h)return;
    const light=mask.polarity==='light',value=k=>light?255-gray[k]:gray[k];
    let fg=255,bg=0,tip=255,tipRow=-1;
    for(let y=0;y<h;y++){
      const start=(b.y+y)*mask.width+b.x;
      for(let x=0;x<span;x++){
        const k=start+x,v=value(k);
        if(x>=b.width&&mask.data[k])return;
        if(x===b.width&&mask.data[k-1]&&v<tip){tip=v;tipRow=y;}
        fg=Math.min(fg,v);bg=Math.max(bg,v);
      }
    }
    if(bg-fg<40||bg-tip<.2*(bg-fg))return;
    // Project 4x4 subcell coverage from the 64x64 bit grid. Compare soft
    // Dice separately against binary ink and the original grayscale silhouette.
    function fit(t,checkTip){
      const w=Math.round(t.ratio*h),rows=t.fine.rows;
      let ink=0,tone=0,area=0,inkDot=0,toneDot=0;
      for(let y=0;y<h;y++)for(let x=0;x<span;x++){
        let count=0;
        if(x<w)for(let j=0;j<4;j++){
          const offset=2*Math.floor((4*y+j+.5)*16/h);
          for(let a=0;a<4;a++){
            const u=Math.floor((4*x+a+.5)*16/w);
            count+=(rows[offset+(u>>>5)]>>>(u&31))&1;
          }
        }
        // Both rasters must put ink at the measured gray tip itself.
        if(checkTip&&y===tipRow&&x===b.width&&count<4)return [0,0];
        const k=(b.y+y)*mask.width+b.x+x,p=count/16,v=(bg-value(k))/(bg-fg);
        ink+=mask.data[k];tone+=v*v;area+=p*p;inkDot+=p*mask.data[k];toneDot+=p*v;
      }
      return [2*inkDot/(ink+area),2*toneDot/(tone+area)];
    }
    let score=1;
    for(let s=0;s<2;s++){
      const scores=pairs.map((pair,j)=>fit(pair[s],j===1));
      for(let k=0;k<2;k++){
        const best=scores[1][k];
        if(best<.94||scores.some((other,j)=>j!==1&&best-other[k]<.06))return;
        score=Math.min(score,best);
      }
    }
    return {id:next.id,score,projected:true};
  }
  // Revisit only unresolved neighbours after threshold and page selection.
  // Original ink stays in the graph, including the unsplit alternative.
  async function reviewBridges(result,shared,options){
    const eligible=t=>!t.certain&&!t.manual&&t.id&&t.score>=(t.candidates[1]?.score||0);
    let mask,checked=0,count=result.lines.reduce((n,l)=>n+l.tokens.length,0);
    for(const line of result.lines){
      const {height,y}=line.box;
      if(height<40||height>96||line.pageMatching||line.hysteresis||line.sampling||line.thresholdConsensus)continue;
      for(let i=0;i<line.tokens.length&&checked<8;){
        if(!eligible(line.tokens[i])){i++;continue;}
        const start=i;
        while(i<line.tokens.length&&eligible(line.tokens[i]))i++;
        if(i-start>4)continue;
        const before=line.tokens.slice(start,i),x=before[0].box.x,last=before.at(-1).box,width=last.x+last.width-x;
        if(width<height*.8||width>height*3||!before.some(t=>t.score<.8))continue;
        if(checked++)await yieldSlice();
        if(options.cancelled?.())throw Error('已取消识别。');
        if(!mask)mask=binarizeGray(shared.grayData.gray,shared.grayData.hist,result.width,result.height,{threshold:result.threshold,polarity:result.polarity});
        const box={x,y,width,height},atoms=atomsFor(mask,box,'bridge-cuts');
        if(atoms.length<2||atoms.length>40)continue;
        const after=matchAtoms(mask,box,shared.templates,atoms,atoms.length);
        if(after.length<2||after.length>4||count+after.length-before.length>1500||
          after.some(t=>!t.id||t.box.height<30||t.score<.84||t.score-(t.candidates[1]?.score||0)<.035)||
          after.length===before.length&&after.every((t,j)=>t.id===before[j].id)||
          before.some(t=>t.score>=.84&&!after.some(a=>a.id===t.id&&overlap(t.box,a.box)>=.85))||
          fixedHeightEvidence(after,height)<=fixedHeightEvidence(before,height)+.06)continue;
        // New boundaries cannot confirm themselves, even with a strong match.
        for(const t of after)t.certain=false;
        line.tokens.splice(start,before.length,...after);
        i=start+after.length;count+=after.length-before.length;
        line.segmentation={method:'bridge-cuts',sourceHeight:height};
      }
    }
  }
  // Several detached glyphs can share a blank scanline. rowBands tests a
  // single shape there, so a whole row can survive as two weak fragments.
  async function reviewDetachedRows(result,shared,options){
    const weak=line=>!line.sampling&&!line.hysteresis&&!line.pageMatching&&!line.thresholdConsensus&&
      line.tokens.every(t=>!t.manual&&!t.certain&&t.candidates.every(c=>c.score<.72));
    const {lines,width,height}=result;
    let mask,checked=0;
    for(let i=0;i+1<lines.length&&checked<12;i++){
      const top=lines[i],bottom=lines[i+1];
      if(!weak(top)||!weak(bottom))continue;
      const start=top.box.y,end=bottom.box.y+bottom.box.height,h=end-start;
      const from=start+top.box.height,to=bottom.box.y;
      if(h<30||to<=from||to-from>=h*.4)continue;
      if(checked++)await yieldSlice();
      if(options.cancelled?.())throw Error('已取消识别。');
      if(!mask)mask=binarizeGray(shared.grayData.gray,shared.grayData.hist,width,height,result);
      // Never bridge a discarded third band. Search the native graph with
      // all its unknown edges, then require clean gaps between glyphs.
      if(bounds(mask,0,from,width,to))continue;
      const box=bounds(mask,0,start,width,end),atoms=atomsFor(mask,box);
      if(atoms.length<2||atoms.length>64)continue;
      const tokens=matchAtoms(mask,box,shared.templates,atoms,14);
      if(tokens.length<2||tokens.length>top.tokens.length+bottom.tokens.length)continue;
      const supported=(t,k)=>{
        if(!t.certain||t.score<.90)return false;
        const b=t.box,prev=tokens[k-1]?.box,rows=shared.templates.find(p=>p.id===t.id)?.fine?.rows;
        if(!rows||prev&&prev.x+prev.width>=b.x)return false;
        // The actual gap must cross an interior blank row of the winning
        // template. Each half must contribute ink, yet be weaker on its own.
        const mid=Math.floor(((from+to)/2-b.y)*64/b.height);
        if(mid<1||mid>=63||rows[mid*2]||rows[mid*2+1])return false;
        const upper=bounds(mask,b.x,start,b.x+b.width,from),lower=bounds(mask,b.x,to,b.x+b.width,end);
        if(!upper||!lower||lower.y-upper.y-upper.height>=b.height*.4)return false;
        return [upper,lower].every(part=>t.score>=(matchDescriptor(describe(mask,part),shared.templates)[0]?.score||0)+.06);
      };
      if(!tokens.every(supported))continue;
      for(const t of tokens)t.certain=false;
      lines.splice(i,2,{box,tokens,segmentation:{method:'detached-rows',sourceHeight:h}});
    }
  }
  // Two separate strokes can both fade beyond the tight right edge. Their
  // shared extension can recover a shape outside the original shortlist.
  function pairedTips(token,right,result,gray,templates){
    const {box:b,candidates}=token,h=b.height;
    if(token.certain||token.manual||!token.id||token.thresholdConsensus||token.thresholdStable!==undefined||
       h<30||h>96||token.segmentationMargin<.045||token.score<.72||token.score>=.84||
       candidates.length<2||token.score-candidates[1].score<.035)return;
    const span=Math.min(right-b.x,b.width+Math.floor(.4*h)+1,Math.floor(1.9*h)+1);
    if(span-b.width<=.1*h||!hasSoftEdges(gray,result.width,b,result.threshold,result.polarity))return;
    const light=result.polarity==='light',split=light?254-result.threshold:result.threshold;
    const patch=new Uint8Array(span*h);
    let fg=255,bg=0;
    for(let y=0;y<h;y++)for(let x=0;x<span;x++){
      const v=gray[(b.y+y)*result.width+b.x+x],a=light?255-v:v;
      patch[y*span+x]=a;
      if(x>=b.width&&a<=split)return;
      fg=Math.min(fg,a);bg=Math.max(bg,a);
    }
    const soft=Math.min(Math.round(split+(bg-split)/3),Math.floor(bg-.2*(bg-fg)));
    if(split<8||soft<=split)return;
    // Trace from real ink, require a clear channel between the tips and
    // stop before a neighbour, the image edge or an incomplete contour.
    const tips=[];
    let width=b.width,band=0;
    for(let y=0;y<h;y++){
      const row=y*span;
      if(patch[row+b.width-1]>split){
        let x=span-1;
        while(x>=b.width/2&&patch[row+x]>soft)x--;
        if(x<b.width/2)band++;
        continue;
      }
      let end=b.width;
      while(end<span&&patch[row+end]<=soft)end++;
      if(end===span)return;
      if(end-b.width>=.1*h){tips.push({y,end,band});width=Math.max(width,end);}
    }
    if(!tips.length||tips[0].band===tips.at(-1).band)return;
    function sample(w,threshold){
      const data=new Uint8Array(w*h);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++)data[y*w+x]=Number(patch[y*span+x]<=threshold);
      return describe({width:w,height:h,data},{x:0,y:0,width:w,height:h});
    }
    // The inferred extent must independently win against the entire pool
    // at the source, core and contour thresholds. Never export a probe score.
    const native=sample(b.width,split),prior=strokeErrors(native.fine,templates.find(t=>t.id===token.id).fine);
    let target;
    for(const level of [split,split-8,soft]){
      const probe=sample(width,level),[first,second]=matchDescriptor(probe,templates);
      if(!second||first.score<Math.max(.84,token.score+.06)||first.score-second.score<.06)return;
      if(!target){
        if(candidates.some(c=>c.id===first.id))return;
        target=templates.find(t=>t.id===first.id);
        // Check each tip at its own horizontal and vertical position.
        for(const {y,end} of tips){
          const u=Math.floor((end-.5)*64/width),v=Math.floor((y+.5)*64/h);
          if(!(target.fine.wide[2*v+(u>>>5)]>>>(u&31)&1))return;
        }
      }
      if(first.id!==target.id||!improvesStrokes(prior,strokeErrors(probe.fine,target.fine)))return;
    }
    const choice=matchDescriptor(native,[target])[0];
    // Keep the native aspect and unknown-edge gates, including tied cutoffs.
    if(choice&&choice.score>=.35&&choice.score<candidates.at(-1).score)return choice;
  }
  // A short, blurred stroke can shrink the tight box and make a different
  // shape look convincing. Compare column ink in two separated bands at
  // native aspect. Nothing outside the original box supplies evidence.
  function bandChoice(token,right,result,gray,templates){
    const {box:b,candidates}=token,{width:w,height:h}=b;
    if(!token.certain||token.manual||token.thresholdStable!==undefined||token.thresholdConsensus||
       h<30||h>64||w>1.9*h||token.score>.94||candidates.length<2)return;
    const light=result.polarity==='light',split=light?254-result.threshold:result.threshold;
    const value=k=>light?255-gray[k]:gray[k];
    let fg=255,bg=0,blank=0,gap=0,cut=0;
    for(let y=0;y<h;y++){
      let ink=false;
      for(let x=0,k=(b.y+y)*result.width+b.x;x<w;x++){
        const v=value(k+x);
        fg=Math.min(fg,v);bg=Math.max(bg,v);
        if(bg-fg>=40)return;
        if(v<=split)ink=true;
      }
      if(ink){
        if(blank>gap){gap=blank;cut=y-Math.ceil(gap/2);}
        blank=0;
      }else blank++;
    }
    if(bg-fg<18||gap<.1*h||cut-gap/2<.15*h||h-cut-gap/2<.15*h)return;
    const pair=width=>[new Float64Array(width),new Float64Array(width)];
    const tone=pair(w),binary=pair(w);
    let middle=0,area=0;
    for(let y=0;y<h;y++){
      const side=Number(y>=cut);
      for(let x=0,k=(b.y+y)*result.width+b.x;x<w;x++){
        const v=value(k+x);
        if(bg-v>.05*(bg-fg))area++;
        if(v>fg+.2*(bg-fg)&&v<bg-.2*(bg-fg))middle++;
        tone[side][x]+=bg-v;binary[side][x]+=Number(v<=split);
      }
    }
    if(!area||middle<.2*area)return;
    // Smooth the pixel bins symmetrically. Keep the full template norm:
    // clipped ink never improves the fit by disappearing from its denominator.
    const smooth=(a,i)=>(a[i-1]||0)+2*(a[i]||0)+(a[i+1]||0);
    function cosine(a,b){
      let dot=0,aa=0,bb=0;
      for(let x=-1;x<=Math.max(a.length,b.length);x++){
        const p=smooth(a,x),q=smooth(b,x);
        dot+=p*q;aa+=p*p;bb+=q*q;
      }
      return aa&&bb?dot/Math.sqrt(aa*bb):0;
    }
    const fits=candidates.map(c=>{
      const t=templates.find(t=>t.id===c.id),span=Math.round(t.ratio*h),cols=pair(span);
      for(let y=0;y<64;y++){
        const band=cols[Number((y+.5)*h>=64*cut)];
        for(let x=0;x<64;x++)if(t.fine.rows[2*y+(x>>>5)]>>>(x&31)&1)band[Math.floor((x+.5)*span/64)]++;
      }
      const fit=source=>Math.min(cosine(source[0],cols[0]),cosine(source[1],cols[1]));
      return {c,span,tone:fit(tone),binary:fit(binary)};
    });
    const best=fits.find(f=>f.tone>=.96&&f.binary>=.96&&fits.every(g=>g===f||
      f.tone-g.tone>=.06&&f.binary-g.binary>=.06));
    if(!best||best.c===candidates[0]||best.c.score<.35||candidates.some(c=>c!==best.c&&c.score===best.c.score))return;
    if(best.span-w>=.1*h&&best.span-w<=.4*h&&b.x+best.span<=right)return best.c;
  }
  // A vertical cut may hand the tip of one stroke to the next glyph. Split
  // only the evidence, never the source rectangles, by whole ink components.
  async function reviewInterleaved(result,shared,options){
    const {width:stride,threshold,polarity}=result,light=polarity==='light',core=threshold+(light?8:-8);
    if(core<0||core>254)return;
    let checked=0;
    for(const line of result.lines){
      const {tokens,box:{height,y}}=line;
      if(height<40||height>96||line.pageMatching||line.sampling||line.hysteresis||line.thresholdConsensus)continue;
      for(let i=0;i+1<tokens.length&&checked<8;i++){
        const a=tokens[i],b=tokens[i+1],x=a.box.x,cut=b.box.x-x,width=cut+b.box.width;
        if(a.box.width!==cut||width>3*height||!a.id||!b.id||a.manual||b.manual||a.vectorRefinement||b.vectorRefinement)continue;
        // A third touching glyph could be part of the same component.
        const prev=tokens[i-1]?.box,next=tokens[i+2]?.box;
        if(prev&&prev.x+prev.width>=x||next&&next.x<=x+width)continue;
        const weak=a.score<b.score?a:b,strong=weak===a?b:a;
        if(weak.certain||weak.score>=.84||strong.score<.84||weak.candidates.length<2||
           weak.score-weak.candidates[1].score<.035||strong.score-(strong.candidates[1]?.score||0)<.035)continue;
        if(checked++)await yieldSlice();
        if(options.cancelled?.())throw Error('已取消识别。');
        function probe(level){
          const patch=()=>({width,height,data:new Uint8Array(width*height)});
          const mask=patch(),left=patch(),right=patch();
          for(let row=0,k=0;row<height;row++)for(let col=0;col<width;col++){
            const v=shared.grayData.gray[(y+row)*stride+x+col];
            mask.data[k++]=Number(light?v>level:v<=level);
          }
          let tied=false;
          componentCuts(mask,{x:0,y:0,width,height},(lo,hi,qx,qy,n)=>{
            const mid=lo+hi+1;
            if(mid===2*cut)tied=true;
            const side=mid<2*cut?left:right;
            for(let j=0;j<n;j++)side.data[qy[j]*width+qx[j]]=1;
          });
          const l=bounds(left),r=bounds(right);
          if(tied||!l||!r||l.x+l.width<=r.x||Math.min(l.height,r.height)<height*.85)return;
          function winner(side,box,token){
            if(overlap({...box,x:x+box.x,y:y+box.y},token.box)<(token===strong?.85:.7))return;
            const [best,rival]=matchDescriptor(describe(side,box),shared.templates);
            if(rival&&best.score>=.9&&best.score-rival.score>=.06)return best.id;
          }
          const first=winner(left,l,a),second=winner(right,r,b);
          if(strong===a?first!==a.id:second!==b.id)return;
          return weak.candidates.find(c=>c.id===(weak===a?first:second));
        }
        const choice=probe(threshold);
        if(!choice||choice.id===weak.id||choice.score<.35||weak.candidates.some(c=>c!==choice&&c.score===choice.score)||probe(core)!==choice)continue;
        // Keep the native score and pending status. Stability belonged to
        // the old reading, not to the suggestion from partitioned ink.
        const {thresholdStable,...token}=weak;
        tokens[weak===a?i:i+1]={...token,id:choice.id,score:choice.score,candidates:[choice,...weak.candidates.filter(c=>c!==choice)]};
        i++;
      }
    }
  }
  // A horizontal tear can displace the lower part of an entire row. Each
  // isolated glyph votes independently for one scanline and one translation.
  async function reviewScanSteps(result,shared,options){
    const {width:stride,threshold,polarity}=result,{gray}=shared.grayData;
    const light=polarity==='light',core=threshold+(light?8:-8);
    if(core<0||core>254)return;
    const ink=(i,level)=>light?gray[i]>level:gray[i]<=level;
    function step(b){
      const {x,y,width,height}=b,edge=Math.ceil(height/5);
      let cut,peak=0,tied=false;
      for(let row=y+edge;row<y+height-edge;row++){
        const at=row*stride+x;
        let diff=0;
        for(let i=at;i<at+width;i++)diff+=ink(i,threshold)!==ink(i-stride,threshold);
        if(diff>peak){peak=diff;cut=row;tied=false;}
        else if(diff===peak)tied=true;
      }
      if(tied||peak<6)return;
      // Count the overlap inside this box only. Shifting ink past either
      // edge must still incur its full mismatch, even near another glyph.
      const at=cut*stride+x;
      let dx=0,best=0;
      for(let d=-8;d<=8;d++){
        let gain=0;
        for(let j=0;j<width;j++)if(ink(at+j-stride,threshold)){
          gain+=Number(j+d>=0&&j+d<width&&ink(at+j+d,threshold))-Number(ink(at+j,threshold));
        }
        if(gain>best){dx=d;best=gain;tied=false;}
        else if(gain===best)tied=true;
      }
      if(!tied&&Math.abs(dx)>=3&&2*best>=.6*peak)return {cut,dx};
    }
    function winner(b,{cut,dx},level){
      const width=b.width+Math.abs(dx),height=b.height,data=new Uint8Array(width*height);
      for(let y=0;y<height;y++){
        const at=(b.y+y)*stride+b.x,start=y*width+Math.max(dx,0)-(b.y+y>=cut?dx:0);
        for(let x=0;x<b.width;x++)data[start+x]=ink(at+x,level);
      }
      const [first,next]=matchDescriptor(describe({width,height,data}),shared.templates);
      if(next&&first.score>=.9&&first.score-next.score>=.06)return first.id;
    }
    let checked=0;
    for(const line of result.lines){
      const {tokens,box:{height}}=line;
      if(height<40||height>96||tokens.length<4||tokens.length>32||line.segmentation||line.sampling||
         line.pageMatching||line.hysteresis||line.thresholdConsensus||tokens.filter(t=>t.id&&!t.certain&&t.score<.84).length<3)continue;
      if(checked++>=8)break;
      await yieldSlice();
      if(options.cancelled?.())throw Error('已取消识别。');
      const votes=tokens.map((t,i)=>{
        const b=t.box,prev=tokens[i-1]?.box,next=tokens[i+1]?.box;
        if(!t.id||b.height<height*.8||b.width>2*height||prev&&prev.x+prev.width>=b.x||next&&b.x+b.width>=next.x)return;
        return step(b);
      });
      for(let i=0;i<tokens.length;i++){
        const t=tokens[i],v=votes[i];
        if(!v||!t.id||t.manual||t.certain||t.score>=.84||t.vectorRefinement||t.thresholdStable!==undefined||
           t.candidates.length<2||t.score-t.candidates[1].score<.035||t.segmentationMargin<.045)continue;
        if(votes.filter(p=>p&&p.cut===v.cut&&p.dx===v.dx).length<=tokens.length/2)continue;
        const id=winner(t.box,v,threshold);
        if(!id||id===t.id||winner(t.box,v,core)!==id)continue;
        const choice=t.candidates.find(c=>c.id===id);
        if(!choice||choice.score<.35||t.candidates.some(c=>c!==choice&&c.score===choice.score))continue;
        // Only reorder pending native alternatives, keeping their raw scores.
        tokens[i]={...t,id,score:choice.score,candidates:[choice,...t.candidates.filter(c=>c!==choice)]};
      }
    }
  }
  // Tiny soft strokes can lose their relative ink coverage at binarization.
  // Integrate source pixels over each cell, including fractional edge pixels.
  // The common area factor cancels out of the centered correlation.
  function coverageChoice(t,result,shared){
    const {box:b,candidates}=t,{width:w,height:h}=b,{gray}=shared.grayData;
    if(!t.id||t.manual||t.certain||t.vectorRefinement||t.thresholdStable!==undefined||t.thresholdConsensus||
       h<12||h>=30||w<8||w>2*h||t.segmentationMargin<.045||candidates.length<2||
       t.id!==candidates[0].id||t.score<.65||t.score>=.84||t.score-candidates[1].score>=.035||
       candidates.some((c,i)=>i&&c.score>=candidates[i-1].score)||
       !hasSoftEdges(gray,result.width,b,result.threshold,result.polarity))return;
    const shapes=candidates.map(c=>shared.templates.filter(shape=>shape.id===c.id));
    if(shapes.some(group=>group.length!==1||!group[0].fine))return;
    const light=result.polarity==='light';
    function winner(size){
      const cells=new Float64Array(size*size);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const v=gray[(b.y+y)*result.width+b.x+x],ink=light?v:255-v;
        for(let j=Math.floor(y*size/h);j*h<(y+1)*size;j++){
          const dy=Math.min((j+1)*h,(y+1)*size)-Math.max(j*h,y*size);
          for(let i=Math.floor(x*size/w);i*w<(x+1)*size;i++){
            const dx=Math.min((i+1)*w,(x+1)*size)-Math.max(i*w,x*size);
            cells[j*size+i]+=ink*dx*dy;
          }
        }
      }
      let best=0,next=0,choice;
      for(const [i,c] of candidates.entries()){
        const template=shapes[i][0];
        const rows=size===8?template.rows:template.fine.rows,stride=size>>>3,n=cells.length;
        let sx=0,sy=0,xx=0,yy=0,xy=0;
        for(let k=0;k<n;k++){
          // One cell spans a 4x4 block of the 32 or 64 pixel template.
          const at=Math.floor(k/size)*4*stride+((k%size)>>>3),shift=(k&7)*4;
          let y=0;
          for(let r=0;r<4;r++)y+=BIT_COUNTS[(rows[at+r*stride]>>>shift)&15];
          const x=cells[k];
          sx+=x;sy+=y;xx+=x*x;yy+=y*y;xy+=x*y;
        }
        const norm=Math.sqrt((n*xx-sx*sx)*(n*yy-sy*sy));
        if(!norm)return;
        const score=(n*xy-sx*sy)/norm;
        if(score>best){next=best;best=score;choice=c;}
        else if(score>next)next=score;
      }
      if(best>=.75&&best-next>=.06)return choice;
    }
    // Require agreement at both scales. A fifth-place tie beyond the
    // shortlist is invisible, so never promote its last slot.
    const c=winner(8);
    if(c&&c!==candidates[0]&&c!==candidates[4]&&c.score>=.6&&winner(16)===c)return c;
  }
  async function recognize(image,templateMasks,options={},progress=()=>{}){
    const shared={},reviews=[];
    // A short final slice can finish before a queued Cancel click runs.
    // Start the fallback's wait after the last row of each pass so normal
    // yields can satisfy it. Only this job's latest notification matters.
    let lastRowTurn;
    const report=options.cancelled?p=>{
      progress(p);
      if(p.done===p.total)lastRowTurn=new Promise(resolve=>setTimeout(resolve,0));
    }:progress;
    let result=await recognizeRaster(image,templateMasks,options,report,shared);
    if(options.threshold==null&&options.detail!==false&&result.lines.length){
      await reviewSoftWidths(result,shared.grayData.gray,shared.templates,options);
      await reviewBridges(result,shared,options);
      if(result.lines.length>1)await reviewDetachedRows(result,shared,options);
      for(const line of result.lines){
        if(line.segmentation||line.pageMatching||line.hysteresis||line.sampling||line.thresholdConsensus)continue;
        for(let i=0;i<line.tokens.length;i++){
          if(i%64===0){
            await yieldSlice();
            if(options.cancelled?.())throw Error('已取消识别。');
          }
          const t=line.tokens[i],right=line.tokens[i+1]?.box.x??result.width;
          if(t.certain){
            const choice=bandChoice(t,right,result,shared.grayData.gray,shared.templates);
            if(choice)reviews.push({t,choice});
            continue;
          }
          const c=pairedTips(t,right,result,shared.grayData.gray,shared.templates);
          if(c)line.tokens[i]={...t,id:c.id,score:c.score,candidates:[c,...t.candidates.slice(0,4)]};
        }
      }
    }
    if(options.vectorProfile&&options.threshold==null&&options.detail!==false&&result.lines.length){
      result=await reviewVectors(image,templateMasks,options,report,shared,result);
    }
    // Certain tokens pass through vector review unchanged. Apply the veto
    // last so it cannot trigger a new pass or lend support to other matches.
    for(const {t,choice} of reviews){
      t.certain=false;t.id=choice.id;t.score=choice.score;
      t.candidates=[choice,...t.candidates.filter(c=>c!==choice)];
    }
    if(options.threshold==null&&options.detail!==false&&result.lines.length){
      await reviewInterleaved(result,shared,options);
      await reviewScanSteps(result,shared,options);
      for(const line of result.lines){
        if(line.box.height>=30||line.segmentation||line.sampling||line.pageMatching||line.hysteresis||line.thresholdConsensus)continue;
        for(let i=0;i<line.tokens.length;i++){
          if(i%32===0){
            await yieldSlice();
            if(options.cancelled?.())throw Error('已取消识别。');
          }
          const t=line.tokens[i],choice=coverageChoice(t,result,shared);
          if(choice)line.tokens[i]={...t,id:choice.id,score:choice.score,candidates:[choice,...t.candidates.filter(c=>c!==choice)]};
        }
      }
    }
    if(lastRowTurn){
      await lastRowTurn;
      if(options.cancelled?.())throw Error('已取消识别。');
    }
    return result;
  }
  async function reviewVectors(image,templateMasks,options,progress,shared,result){
    if(options.cancelled?.())throw Error('已取消识别。');
    const profile=prepareVectorProfile(options.vectorProfile,templateMasks.map(t=>t.id));
    if(!result.lines.some(row=>row.tokens.some(token=>!token.certain&&!token.manual&&token.id&&token.box.height>=16)))return {...result,vectorReview:{checked:0,changed:0}};
    const templates=shared.templates||prepareTemplates(templateMasks,options);
    const {gray,hist}=shared.grayData||grayImage(image);
    const mask=binarizeGray(gray,hist,image.width,image.height,{threshold:result.threshold,polarity:result.polarity});
    const delta=result.polarity==='dark'?8:-8,preferred=result.threshold+delta,altThreshold=preferred<0||preferred>254?result.threshold-delta:preferred;
    let alternate=null,checked=0,changed=0;
    const lines=[];
    for(const [row,line] of result.lines.entries()){
      if(options.cancelled?.())throw Error('已取消识别。');
      const tokens=line.tokens.map((token,i)=>{
        if(token.certain||token.manual||!token.id||token.box.height<16)return token;
        checked++;
        const winner=source=>{
          const observed=describe(source,token.box),native=matchDescriptor(observed,templates);
          return vectorWinner(observed,native,token.id,token.box.height,profile)||
            projectedTip(line,i,gray,source,templates,profile,observed,native);
        };
        const first=winner(mask);
        if(!first||first.id===token.id)return token;
        if(!alternate)alternate=binarizeGray(gray,hist,image.width,image.height,{threshold:altThreshold,polarity:result.polarity});
        const second=winner(alternate);
        if(second?.id!==first.id||second.projected!==first.projected)return token;
        const candidate=token.candidates.find(c=>c.id===first.id);if(!candidate)return token;
        changed++;
        return {...token,id:first.id,score:candidate.score,certain:false,candidates:[candidate,...token.candidates.filter(c=>c.id!==first.id)],vectorRefinement:{from:token.id,minScore:Math.min(first.score,second.score)}};
      });
      lines.push({...line,tokens});
      progress({done:row+1,total:result.lines.length,pass:6,stage:'vector'});
      await yieldSlice(row===0||row===result.lines.length-1);
    }
    if(options.cancelled?.())throw Error('已取消识别。');
    return {...result,lines,vectorReview:{checked,changed}};
  }
  function tokenGlyph(token){return token.id||token.candidates?.[0]?.id||null;}
  function tokenReading(token,mapping){
    const id=tokenGlyph(token);if(!id)return '[?]';
    const value=typeof mapping[id]==='string'?mapping[id]:'';
    return value||'[未映射]';
  }
  function transcribe(result,mapping,{joinLines=false,separate=false}={}){
    return result.lines.map(line=>line.tokens.map(t=>tokenReading(t,mapping)).join(separate?' · ':'')).join(joinLines?'':'\n');
  }
  function toWriter(result,mapping,{joinLines=false}={}){
    let text='';const spans=[];
    result.lines.forEach((line,index)=>{
      if(index&&!joinLines)text+='\n';
      for(const token of line.tokens){
        const value=tokenReading(token,mapping),start=text.length;text+=value;
        const id=tokenGlyph(token);
        if(id)spans.push({glyph:id,start,end:text.length,text:value});
      }
    });
    return {text,spans};
  }
  return {binarize,bounds,describe,prepareTemplates,prepareVectorProfile,matchDescriptor,rowBands,recognizeLine,recognize,thresholdConsensus,tokenGlyph,tokenReading,transcribe,toWriter};
});
