/* Local pixel matching with manual review; no semantic glyph inference. */
globalThis.SirenUI={mount({assets,path,wordData,textFormatter,notify}){
  const $=id=>document.getElementById(id),C=SirenCore,R=SirenReview,stage=$('siren-stage'),context=stage.getContext('2d');
  const containsLocator=SirenRecognition.createRecognitionBoundary(assets.base,path);
  const docs={generate:C.create(),review:C.create('review')},history={generate:SirenMemory.createHistory(),review:SirenMemory.createHistory()},selections={generate:0,review:0};
  let mode='generate',groupIndex=0,itemId=null,images=null,geometry=null,ready=false,drag=null,contactMode=false,pendingPoint=null,precisionEdit=null;
  const stripBounds=new WeakMap(),tile=document.createElement('canvas');tile.width=600;tile.height=600;
  let source=null,rawSource=null,photoState={quarterTurns:0,angle:0,equalize:false},sourceTicket=0,sourceLoading=false,importTicket=0,loadingImport=false,keyboardPoint=null,templates=null,scanBusy=false,scanTicket=0;
  let deep=null,missing=null,reviewFocus=null;
  let demoIndex=0,demoTimer=null,demoSignature='';
  let scanPreview=null,differenceSignature='';
  let reviewOpen=false,sourceExpanded=false,viewMode='view',zoom=1,viewGesture=null,contactGesture=null,precisionOrigin='stage';
  let located=[],locationGroupId=null,rawProjection=null,formattedProjection=null;
  const sourceRegions=new Map();let sourcePaintKey='';
  const keyboardImages=[];
  const manualImages=new Map(),overlapSources=new Map(),overlapCache=new WeakMap();let overlapEngine=null;
  const groupViews=new Map(),imageIds=new WeakMap();let imageSerial=0,imageSweep=null,matchToken=null,matchSignature='';
  const scan=SirenScan.create({reuseWorkers:true,engineSource:SirenRecognition.workerSource(),onProgress:p=>{
    const stages={'cached':'复用相同图片的计算','base-regions':'分割大螺旋','base-windows':'分窗寻找大螺旋','base-coarse':'寻找大螺旋','base-refine':'对齐大螺旋','group':'匹配分组','letters-coarse':'比较26个字形','letters-refine':'微调字形位置与大小','letters-joint':'整组像素核验','letters-complete':'整理候选'};
    const regionStages={'region-coarse':'细搜定位与字形','region-refine':'精调候选','region-verify':'原图像素核验'};
    $(missing?.running?'siren-missing-status':deep?.running?'siren-deep-status':'siren-scan-status').textContent=(p.index?'第 '+p.index+'/'+p.count+' 组 · ':'')+(p.parallel>1?p.parallel+'线程并行 · ':'')+(stages[p.stage]||regionStages[p.stage]||'正在匹配')+' '+Math.round((p.progress||0)*100)+'%';
  }});
  window.addEventListener('pagehide',()=>scan.dispose?.());
  const revisions={generate:0,review:0},savedRevisions={generate:0,review:0};
  const backgrounds=SirenMemory.createImageCache(image,scheduleImageSweep),drafts={generate:null,review:null},formatter=textFormatter||BabelianTextFormat.create(wordData);
  drafts.generate=SirenFormat.createDraft(formatter,BabelianTextFormat);drafts.review=SirenFormat.createDraft(formatter,BabelianTextFormat);
  const translation=BabelianTranslation.createSession(BabelianTranslation.createClient(),renderTranslation);
  const doc=()=>docs[mode],g=()=>doc().groups[groupIndex],item=()=>g()?.items.find(i=>i.id===itemId),draft=()=>drafts[mode];
  const note=text=>{$('siren-status').textContent=text;};
  const analysis=group=>drag&&group===g()?drag.analysis:geometry?.analyze(group,mode==='review');
  function demoPlan(){return g()&&globalThis.SirenReadingGuide?.plan(g(),analysis(g()))||{entries:[],points:[],missing:0};}
  function stopDemo(close=false){if(demoTimer!==null){clearTimeout(demoTimer);demoTimer=null;}if(close)$('siren-reading-demo').open=false;$('siren-reading-play').textContent='播放';}
  function renderDemo(){
    if(!globalThis.SirenReadingGuide||!$('siren-reading-demo').open)return;
    const signature=JSON.stringify([mode,g()&&viewKey(g())]);if(signature!==demoSignature){stopDemo();demoIndex=0;demoSignature=signature;}
    if(scanBusy||loadingImport||sourceLoading||drag)stopDemo(true);
    const plan=demoPlan(),n=plan.entries.length;demoIndex=Math.max(0,Math.min(demoIndex,n-1));
    $('siren-reading-step').max=String(Math.max(1,n));$('siren-reading-step').value=String(demoIndex+1);$('siren-reading-step').disabled=!n;
    $('siren-reading-prev').disabled=!n||demoIndex===0;$('siren-reading-next').disabled=!n||demoIndex===n-1;$('siren-reading-play').disabled=!n;
    const e=plan.entries[demoIndex];$('siren-reading-status').textContent=e?`第 ${demoIndex+1} / ${n} 步：${e.letter}${e.unconfirmed?'（候选，尚未确认）':''}。${e.tied?' 首交点接近同序，请复核。':''}${e.sensitive?' 此处读序对细微位置变化敏感。':''}${plan.missing?` ${plan.missing} 个未定位项未参与演示。`:''}`:`当前没有可定位的交点。${plan.missing?` ${plan.missing} 个字形需要先定位。`:''}`;
  }
  function demoMove(index){stopDemo();demoIndex=index;renderDemo();draw();}
  function demoTick(){
    if(!$('siren-reading-demo').open||$('panel-siren').hidden||document.hidden||scanBusy||drag){stopDemo();return;}
    const plan=demoPlan();if(demoIndex>=plan.entries.length-1){stopDemo();renderDemo();return;}
    demoIndex++;renderDemo();draw();demoTimer=setTimeout(demoTick,1100);
  }
  $('siren-reading-demo').addEventListener('toggle',()=>{if(!$('siren-reading-demo').open)stopDemo();renderDemo();draw();});
  $('siren-reading-prev').addEventListener('click',()=>demoMove(demoIndex-1));$('siren-reading-next').addEventListener('click',()=>demoMove(demoIndex+1));
  $('siren-reading-step').addEventListener('input',()=>demoMove(Number($('siren-reading-step').value)-1));
  $('siren-reading-play').addEventListener('click',()=>{if(demoTimer!==null){stopDemo();return;}const n=demoPlan().entries.length;if(!n)return;if(demoIndex>=n-1)demoIndex=0;renderDemo();draw();$('siren-reading-play').textContent='暂停';demoTimer=setTimeout(demoTick,1100);});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stopDemo();});
  function drawDemo(){
    if(!$('siren-reading-demo').open||drag||!globalThis.SirenReadingGuide)return;const plan=demoPlan(),e=plan.entries[demoIndex];if(!e)return;
    context.save();context.strokeStyle='#b7650b';context.lineWidth=4;context.beginPath();let started=false;
    for(const p of plan.points){if(p.at>e.at)break;if(!started){context.moveTo(p.x,p.y);started=true;}else context.lineTo(p.x,p.y);}context.stroke();
    const p=e.point;if(p){context.fillStyle='#b7650b';context.beginPath();context.arc(p.x,p.y,8,0,Math.PI*2);context.fill();}
    context.strokeStyle='#1768dc';context.lineWidth=4;context.beginPath();context.arc(e.x,e.y,23,0,Math.PI*2);context.stroke();context.restore();
  }
  const row=group=>C.ordered(group,analysis(group));
  const reading=()=>C.read(doc(),analysis);
  const payload=()=>({text:reading().groups.join(''),spans:[]});
  const incomplete=()=>mode==='review'&&reading().unplaced>0;
  const formatOptions=()=>({punctuate:true});
  function clearLocation(){located=[];locationGroupId=null;$('siren-location').hidden=true;}
  function clearViewGesture(){viewGesture=null;contactGesture=null;$('siren-contact-lens').hidden=true;}
  function setReviewOpen(open){
    reviewOpen=!!open;if(!reviewOpen){setPrecisionOpen(false);showKeyboard(false);clearViewGesture();clearDeep();stopDemo(true);}
    if(reviewOpen&&ready)render();else renderEntry();
  }
  function renderViewport(){
    const review=mode==='review',wrap=$('siren-stage-wrap');
    $('siren-view-mode').setAttribute('aria-pressed',String(viewMode==='view'));
    $('siren-edit-mode').setAttribute('aria-pressed',String(viewMode==='edit'));
    for(const [id,value] of [['fit',1],['2',2],['4',4]])$('siren-zoom-'+id).setAttribute('aria-pressed',String(zoom===value));
    stage.style.width=(zoom*100)+'%';stage.style.maxWidth='none';
    wrap.setAttribute('data-interaction',review?viewMode:'edit');
    $('siren-view-overlay').hidden=!review;$('siren-view-overlay').disabled=!item()?.letter;
    $('siren-view-overlay').setAttribute('aria-pressed',String($('siren-overlay').checked));
    $('siren-view-status').textContent=contactMode?'标记交点：在原图按住并微调准星，松手记录；Esc 取消。':!review||viewMode==='edit'?'调整模式：点击小螺旋可打开精确调节，拖动会移动字形；放大只影响显示。':'查看模式：点击小螺旋可打开精确调节，放大后拖动画面；不会移动字形。';
    $('siren-item-prev').disabled=!g()?.items.length;$('siren-item-next').disabled=!g()?.items.length;
  }
  function setZoom(value){
    if(drag||contactGesture||deep?.drag)return;
    const wrap=$('siren-stage-wrap'),old=zoom,w=wrap.clientWidth||600,h=wrap.clientHeight||w;
    const x=((wrap.scrollLeft||0)+w/2)/old,y=((wrap.scrollTop||0)+h/2)/old;
    zoom=value;renderViewport();wrap.scrollLeft=value===1?0:Math.max(0,x*value-w/2);wrap.scrollTop=value===1?0:Math.max(0,y*value-h/2);
  }
  function resetViewport(){zoom=1;clearViewGesture();$('siren-stage-wrap').scrollLeft=0;$('siren-stage-wrap').scrollTop=0;}
  function showKeyboard(open){$('siren-keyboard-panel').hidden=!open;$('siren-open-add').setAttribute('aria-expanded',String(open&&!itemId));}
  function setPrecisionOpen(open,{focus=false,origin}={}){
    const popup=$('siren-precision-panel');
    if(open&&(!ready||loadingImport||scanBusy||sourceLoading||drag||!item()))return;
    if(open&&origin)precisionOrigin=origin;
    if(open&&mode==='review')reviewOpen=true;
    const wasOpen=!popup.hidden;
    const restoreFocus=!open&&(focus||popup.contains(document.activeElement));
    popup.hidden=!open;$('panel-siren').classList.toggle('siren-precision-active',open);
    if(!open){precisionEdit=null;contactMode=false;clearViewGesture();}
    if(ready&&(open||wasOpen))render();
    if(open&&focus){
      $('siren-precision-close').focus({preventScroll:true});
      if(window.matchMedia?.('(max-width:1000px)').matches)stage.scrollIntoView?.({block:'start'});
    }else if(restoreFocus){
      // Item buttons are rebuilt on render; restore to the current live button.
      const selected=Array.from($('siren-items').children).find(b=>b.getAttribute('aria-pressed')==='true');
      const target=mode==='review'&&!reviewOpen?$('siren-review-toggle'):precisionOrigin==='items'&&selected?selected:stage;
      target.focus({preventScroll:true});
    }
  }
  function closePrecisionKey(event){
    if(event.key!=='Escape'||event.defaultPrevented||$('panel-siren').hidden||$('siren-precision-panel').hidden)return false;
    event.preventDefault();setPrecisionOpen(false,{focus:true});return true;
  }
  function selectItem(id=null,keepKeyboard=false){reviewFocus=null;clearDeep();clearViewGesture();precisionEdit=null;itemId=id;pendingPoint=null;keyboardPoint=id?{x:item().x,y:item().y}:null;contactMode=false;$('siren-key-add').checked=!id;$('siren-key-replace').checked=!!id;if(!keepKeyboard)showKeyboard(false);}
  function renderKeyboardAngle(){
    const point=keyboardPoint||item(),angle=point&&g()?C.rotationFor(g(),point):0;
    for(const img of keyboardImages)img.style.transform='rotate('+angle+'deg)';
    $('siren-key-angle').textContent='对照朝向：'+Math.round(angle)+'°';
  }
  const photoActive=()=>photoState.quarterTurns!==0||Math.abs(photoState.angle)>=.05||photoState.equalize;
  function syncPhotoControls(){
    const hasPrep=!!globalThis.BabelianPhotoPrep,disabled=!rawSource||!ready||scanBusy||sourceLoading||loadingImport||!hasPrep;
    $('siren-deskew-angle').value=String(photoState.angle);
    $('siren-deskew-value').textContent=(photoState.angle>0?'+':'')+photoState.angle+'°';
    $('siren-illumination').checked=photoState.equalize;
    for(const id of ['siren-turn-left','siren-turn-right','siren-deskew-angle','siren-illumination'])$(id).disabled=disabled;
    $('siren-photo-reset').disabled=disabled||!photoActive();
  }
  function applyPhotoPrep(statusText){
    if(!rawSource||!ready||scanBusy||sourceLoading||loadingImport)return;
    try{
      cancelScan();clearMissing();reviewFocus=null;sourceTicket++;sourceRegions.clear();sourcePaintKey=null;
      if(!photoActive()||!globalThis.BabelianPhotoPrep){source=rawSource;}
      else{
        const ratio=Math.min(1,3600/Math.max(rawSource.width,rawSource.height),Math.sqrt(12000000/(rawSource.width*rawSource.height)));
        const work=document.createElement('canvas');work.width=Math.max(1,Math.round(rawSource.width*ratio));work.height=Math.max(1,Math.round(rawSource.height*ratio));
        const wctx=work.getContext('2d',{willReadFrequently:true});wctx.drawImage(rawSource,0,0,work.width,work.height);
        const out=BabelianPhotoPrep.transformImage(wctx.getImageData(0,0,work.width,work.height),photoState);
        const next=document.createElement('canvas');next.width=out.width;next.height=out.height;
        const nctx=next.getContext('2d'),imgData=nctx.createImageData?nctx.createImageData(out.width,out.height):{width:out.width,height:out.height,data:out.data};
        if(imgData.data!==out.data)imgData.data.set(out.data);
        nctx.putImageData(imgData,0,0);source=next;
      }
      const tags=[];
      if(photoState.quarterTurns)tags.push('旋转 '+(photoState.quarterTurns*90)+'°');
      if(Math.abs(photoState.angle)>=.05)tags.push('倾角 '+(photoState.angle>0?'+':'')+photoState.angle+'°');
      if(photoState.equalize)tags.push('光照均衡');
      $('siren-photo-status').textContent=statusText||(tags.length?'已应用：'+tags.join(' · ')+'。请点击“开始识别”。':'已恢复原始图片。');
      renderSource();scanControls();
    }catch(e){$('siren-photo-status').textContent=e.message;}
  }
  function scanControls(refreshEntry=true){
    if(scanBusy||loadingImport||sourceLoading)stopDemo(true);
    $('siren-auto-scan').disabled=!source||!ready||scanBusy||sourceLoading;
    $('siren-missing-toggle').disabled=!source||!ready||scanBusy||sourceLoading||loadingImport||doc().groups.length>=50;
    $('siren-missing-run').disabled=!missing?.region||!!missing?.drag||scanBusy||sourceLoading||loadingImport||doc().groups.length>=50;
    $('siren-missing-add').disabled=!missing?.preview||scanBusy||sourceLoading||loadingImport||missing.revision!==revisions.review||missing.source!==source||doc().groups.length>=50;
    $('siren-next-pending').disabled=mode!=='review'||scanBusy||!!drag||loadingImport||!pendingEntries().length;
    $('siren-fit-group').disabled=!g()?.image||scanBusy;$('siren-fit-group').hidden=mode!=='review';$('siren-scan-cancel').hidden=!scanBusy;
    $('siren-deep-toggle').hidden=mode!=='review';$('siren-deep-toggle').disabled=!g()?.image||scanBusy;
    $('siren-deep-run').disabled=!deep?.region||!!deep?.drag||scanBusy;
    $('siren-deep-apply').disabled=!deep?.preview||scanBusy||!!item()?.positionLocked;
    syncPhotoControls();
    if(refreshEntry)renderEntry();renderScanPreview();renderDifference();
  }
  function renderEntry(){
    const emptyReview=mode==='review'&&!doc().groups.length;
    const tools=$('siren-tools'),results=$('siren-results'),pending=$('siren-pending-tools');
    if(results.parentElement===tools&&results.nextElementSibling!==(mode==='review'?pending:null))tools.insertBefore(results,mode==='review'?pending:null);
    for(const id of ['siren-work-actions','siren-work-note','siren-heading-note','siren-group-toolbar','siren-results','siren-pending-tools'])$(id).hidden=emptyReview||id==='siren-pending-tools'&&mode!=='review';
    $('siren-editor-area').hidden=emptyReview;
    $('siren-review-workspace').hidden=emptyReview||mode==='review'&&!reviewOpen;
    $('siren-review-toggle').textContent=reviewOpen?'收起复核':'展开复核';$('siren-review-toggle').setAttribute('aria-expanded',String(reviewOpen));
    $('siren-source-wrap').classList.toggle('siren-source-compact',mode==='review'&&doc().groups.length>0&&!sourceExpanded&&!missing);
    $('siren-source-toggle').hidden=!source||!doc().groups.length;$('siren-source-toggle').textContent=sourceExpanded?'收起原图预览':'放大原图预览';$('siren-source-toggle').setAttribute('aria-expanded',String(sourceExpanded));
    $('siren-source-area').hidden=!source;
    $('siren-missing-toggle').hidden=!doc().groups.length;$('siren-source-coverage').hidden=!doc().groups.length;
    $('siren-work-note').textContent=history[mode].stats().oversized?'离开前请保存工作。当前单条历史较大，仅保留最近一次撤销。':'离开前请保存塞壬语工作。';
  }
  function cancelScan({keepPreview=false}={}){const hadWork=scanBusy||!!scanPreview||!!deep?.running||!!missing?.running;scanTicket++;scan.cancel();scanBusy=false;if(scanPreview){scanPreview.stopped=true;if(!keepPreview)scanPreview=null;}if(deep)deep.running=false;if(missing){missing.running=false;missing.preview=null;$('siren-missing-preview').hidden=true;}if(hadWork)scanControls();}
  function remember(){history[mode].push(doc());revisions[mode]++;}
  function changed(){clearLocation();clearDeep();clearMissing();translation.invalidate();if(draft().state())draft().update(payload(),formatOptions());collectImages();render();}
  function scheduleImageSweep(){if(imageSweep!==null)return;imageSweep=setTimeout(()=>{imageSweep=null;collectImages();},0);}
  function collectImages(){
    const groups=[...docs.generate.groups,...docs.review.groups,...(scanPreview?[...scanPreview.entries.values()].map(e=>e.group):[]),...(missing?.preview?[missing.preview.group]:[])];
    const keep=backgrounds.prune(groups.map(g=>g.image).filter(Boolean));
    for(const src of overlapSources.keys())if(!keep.has(src))overlapSources.delete(src);
    const ids=new Set([...groups.map(g=>g.id),...history.generate.groupIds(),...history.review.groupIds()]);
    for(const id of sourceRegions.keys())if(!ids.has(id))sourceRegions.delete(id);
  }
  async function withWorkImages(next,apply){
    const sources=[...new Set(next.groups.map(g=>g.image).filter(Boolean))],release=backgrounds.pin(sources);
    try{await Promise.all(sources.map(cropImage));return await apply();}finally{release();collectImages();}
  }
  const viewKey=group=>{const {image,...state}=group;return JSON.stringify(state);};
  function imageKey(src){const decoded=backgrounds.get(src);if(!decoded)return 0;if(!imageIds.has(decoded))imageIds.set(decoded,++imageSerial);return imageIds.get(decoded);}
  function image(src){return new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(Error('图片无法读取，请重新选择。'));img.src=src;});}
  async function cropImage(src){
    if(backgrounds.has(src))return backgrounds.get(src);
    // Inspect the PNG IHDR before decoding to bound imported image dimensions.
    const head=atob(src.split(',')[1].slice(0,44)),bytes=Uint8Array.from(head,c=>c.charCodeAt(0));
    const view=new DataView(bytes.buffer);
    if(bytes.length<24||bytes[0]!==137||String.fromCharCode(...bytes.slice(1,4))!=='PNG'||view.getUint32(16)>1200||view.getUint32(20)>1200||!view.getUint32(16)||!view.getUint32(20))throw Error('工作文件裁片尺寸无效或超过1200像素。');
    return backgrounds.load(src);
  }
  function manualImage(letter){
    if(manualImages.has(letter))return manualImages.get(letter);
    const canvas=document.createElement('canvas'),a=assets.letters[letter];canvas.width=a.width;canvas.height=a.height;
    const ctx=canvas.getContext('2d');ctx.drawImage(images[letter],0,0);ctx.globalCompositeOperation='source-in';ctx.fillStyle='#bb32d3';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.globalCompositeOperation='source-over';manualImages.set(letter,canvas);return canvas;
  }
  function reviewBitmap(group){
    let bitmap=overlapSources.get(group.image);if(bitmap)return bitmap;
    const bg=backgrounds.get(group.image);if(!bg)return null;
    const canvas=document.createElement('canvas');canvas.width=600;canvas.height=600;const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(bg,0,0,600,600);if(!overlapEngine)overlapEngine=SirenRecognition.create(templates);bitmap=overlapEngine.binarize(ctx.getImageData(0,0,600,600));
    overlapSources.set(group.image,bitmap);if(overlapSources.size>3)overlapSources.delete(overlapSources.keys().next().value);return bitmap;
  }
  function renderDifference(){
    const panel=$('siren-difference'),group=g();panel.hidden=mode!=='review'||!group?.image;
    if(panel.hidden){panel.open=false;differenceSignature='';return;}
    if(!panel.open)return;
    const paused=scanBusy||loadingImport||sourceLoading||drag;$('siren-difference-images').hidden=!!paused;
    if(paused){differenceSignature='';$('siren-difference-status').textContent='操作完成后更新对照图。';return;}
    const signature=viewKey(group)+'|'+imageKey(group.image);if(signature===differenceSignature)return;
    try{
      const bitmap=reviewBitmap(group);if(!bitmap)throw Error('原图尚未就绪。');
      const result=overlapEngine.reconstruct(bitmap,{cx:group.cx,cy:group.cy,size:group.baseSize??500,rotation:group.baseRotation??0},group.items.map(p=>({...p,rotation:C.displayRotation(group,p)})));
      const raw=$('siren-difference-source').getContext('2d');raw.clearRect(0,0,600,600);raw.drawImage(backgrounds.get(group.image),0,0,600,600);
      for(const [id,diff] of [['siren-difference-rebuilt',false],['siren-difference-map',true]]){
        const ctx=$(id).getContext('2d'),out=ctx.createImageData(600,600);
        for(let i=0;i<result.ink.length;i++){
          const at=i*4,v=Math.round(255*(1-result.ink[i]));let color=[v,v,v];
          if(diff){const red=result.unexplained[i],blue=result.extra[i],strength=Math.max(red,blue),gray=Math.round(255-bitmap.ink[i]*65);color=strength>.15?(red>=blue?[192,39,39]:[23,104,220]):[gray,gray,gray];}
          out.data[at]=color[0];out.data[at+1]=color[1];out.data[at+2]=color[2];out.data[at+3]=255;
        }ctx.putImageData(out,0,0);
      }
      $('siren-difference-status').textContent='按当前姿态在600×600逻辑画布对照，不重新匹配。'+(result.omitted?result.omitted+' 个未知字形未重建。':'');differenceSignature=signature;
    }catch(e){$('siren-difference-images').hidden=true;$('siren-difference-status').textContent=e.message;}
  }
  $('siren-difference').addEventListener('toggle',renderDifference);
  function placementOverlap(token){
    const group=g(),signature=JSON.stringify([group.cx,group.cy,group.baseSize,group.baseRotation,token.letter,token.x,token.y,token.size,C.displayRotation(group,token)]),old=overlapCache.get(token);
    if(old?.image===group.image&&old.signature===signature)return old.metric;
    if(!overlapEngine)overlapEngine=SirenRecognition.create(templates);
    const bitmap=reviewBitmap(group);if(!bitmap)return null;
    const metric=overlapEngine.measurePlacement(bitmap,group,{...token,rotation:C.displayRotation(group,token)});
    overlapCache.set(token,{image:group.image,signature,metric});return metric;
  }
  function renderOverlap(){
    const selected=item(),token=selected?.manualAdded?selected:!selected?g()?.items.filter(i=>i.manualAdded).at(-1):null,el=$('siren-manual-overlap');
    el.hidden=mode!=='review'||!token?.letter;if(el.hidden)return;
    if(drag?.saved){el.textContent='紫色为人工新增字形，松手后重新计算原图重合度。';return;}
    try{
      const m=placementOverlap(token);el.textContent=m?'人工新增 '+token.letter+'（紫色） · 原图墨迹重合度 '+(m.overlap*100).toFixed(1)+'% · 扣除本组大螺旋底线后：'+(m.independent===null?'独立笔画证据不足':(m.independent*100).toFixed(1)+'%')+'。这是固定位置的图像覆盖，不是字母正确率；邻组笔画也可能影响数值。':'原图尚未就绪。';
    }catch(_){el.textContent='当前原图无法计算重合度，人工新增字形仍可拖动和删除。';}
  }
  function paint(ctx,group,{guides=false,selected=null,overlay=false,review=mode==='review',transparent=false}={}){
    ctx.clearRect(0,0,C.SIZE,C.SIZE);if(!transparent){ctx.fillStyle='#fffdf7';ctx.fillRect(0,0,C.SIZE,C.SIZE);}
    if(!group||!images)return;
    if(review){const bg=backgrounds.get(group.image);if(bg)ctx.drawImage(bg,0,0,600,600);}
    else {ctx.save();ctx.translate(group.cx,group.cy);ctx.rotate((group.baseRotation||0)*Math.PI/180);const size=group.baseSize||500;ctx.drawImage(images.base,-size*assets.base.pivotX,-size*assets.base.pivotY,size,size*assets.base.height/assets.base.width);ctx.restore();}
    const entries=row(group);
    if(guides&&$('siren-path').checked){ctx.save();ctx.strokeStyle='#257b9388';ctx.lineWidth=1.5;ctx.beginPath();(analysis(group)?.points||geometry.basePoints(group)).forEach((p,i)=>{if(i)ctx.lineTo(p.x,p.y);else ctx.moveTo(p.x,p.y);});ctx.stroke();ctx.restore();}
    for(let n=0;n<entries.length;n++){
      const token=entries[n].item,isSelected=selected===token.id;
      if(token.letter&&(!review||token.manualAdded||overlay&&isSelected)){
        ctx.save();ctx.translate(token.x,token.y);ctx.rotate((review?C.displayRotation(group,token):C.rotationFor(group,token))*Math.PI/180);
        if(review)ctx.globalAlpha=token.manualAdded ? 0.7 : 0.55;
        const asset=assets.letters[token.letter],img=review&&token.manualAdded?manualImage(token.letter):images[token.letter];
        // All letters keep the same source frame and the IMG_3491 calibrated scale.
        const w=token.size,h=w*asset.height/asset.width;
        ctx.drawImage(img,-w*(asset.pivotX??.5),-h*(asset.pivotY??.5),w,h);ctx.restore();
      }
      if(guides){
        ctx.save();ctx.strokeStyle=isSelected?'#a66a14':'#267184';ctx.fillStyle=isSelected?'#a66a14':'#267184';ctx.lineWidth=2;
        ctx.beginPath();ctx.arc(token.x,token.y,10,0,Math.PI*2);ctx.stroke();
        ctx.fillRect(token.x-1,token.y-4,2,8);ctx.fillRect(token.x-4,token.y-1,8,2);
        const label=(entries[n].at===null?'?':String(n+1))+':'+(token.letter||'?');ctx.font='bold 20px sans-serif';const width=ctx.measureText(label).width+12;
        ctx.fillStyle='#fffdf7ee';ctx.fillRect(token.x+12,token.y-20,width,26);ctx.fillStyle='#174b56';ctx.fillText(label,token.x+18,token.y);ctx.restore();
        if(!drag){const hits=entries[n].hits||[];ctx.save();for(let j=0;j<hits.length;j++)if(j===0||isSelected){ctx.beginPath();ctx.strokeStyle=j===0?'#c0392b':'#bb8325';ctx.lineWidth=j===0?3:1.5;ctx.arc(hits[j].x,hits[j].y,j===0?7:4,0,Math.PI*2);ctx.stroke();}ctx.restore();}
      }
    }
    if(guides){ctx.strokeStyle='#c74333';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(group.cx-10,group.cy);ctx.lineTo(group.cx+10,group.cy);ctx.moveTo(group.cx,group.cy-10);ctx.lineTo(group.cx,group.cy+10);ctx.stroke();}
  }
  function draw(){if(mode==='review'&&!reviewOpen)return;context.save();context.setTransform(stage.width/600,0,0,stage.height/600,0,0);paint(context,g(),{guides:$('siren-guides').checked,selected:itemId,overlay:$('siren-overlay').checked});
    if(deep&&deep.group===g()){
      const r=deep.region;if(r){context.strokeStyle='#087bea';context.lineWidth=2;context.strokeRect(r.x,r.y,r.width,r.height);}
      const p=deep.preview;if(p){const a=assets.letters[p.letter],h=p.size*a.height/a.width;context.save();context.translate(p.x,p.y);context.rotate(p.rotation*Math.PI/180);context.globalAlpha=.65;context.drawImage(manualImage(p.letter),-p.size*(a.pivotX??.5),-h*(a.pivotY??.5),p.size,h);context.restore();}
    }
    if(reviewFocus&&reviewFocus.groupId===g()?.id&&reviewFocus.itemId===itemId&&item()){
      const token=item();context.save();context.strokeStyle='#b65606';context.lineWidth=4;context.beginPath();context.arc(token.x,token.y,Math.max(18,token.size*.22),0,Math.PI*2);context.stroke();context.restore();
    }
    if(mode==='review'&&located.length){context.save();context.strokeStyle='#1768dc';context.lineWidth=3;for(const p of located.filter(p=>p.groupId===g()?.id)){const token=g().items.find(i=>i.id===p.itemId);if(token){context.beginPath();context.arc(token.x,token.y,Math.max(15,token.size*.32),0,Math.PI*2);context.stroke();}}context.restore();}
    drawDemo();context.restore();}
  function renderLocation(){
    if(!located.length||mode!=='review'){$('siren-location').hidden=true;return;}
    const refs=located.filter(p=>doc().groups.some(g=>g.id===p.groupId&&g.items.some(i=>i.id===p.itemId)));
    if(!refs.length){clearLocation();return;}located=refs;
    const ids=[...new Set(refs.map(p=>p.groupId))];if(!ids.includes(locationGroupId))locationGroupId=ids[0];
    const group=doc().groups.find(g=>g.id===locationGroupId),cv=$('siren-location-preview'),ctx=cv.getContext('2d');
    paint(ctx,group,{review:true});ctx.strokeStyle='#1768dc';ctx.lineWidth=3;
    for(const ref of refs.filter(p=>p.groupId===group.id)){const t=group.items.find(i=>i.id===ref.itemId);ctx.beginPath();ctx.arc(t.x,t.y,Math.max(15,t.size*.32),0,Math.PI*2);ctx.stroke();}
    $('siren-location').hidden=false;$('siren-location-preview').hidden=false;$('siren-location-review').disabled=scanBusy||loadingImport;
    $('siren-location-status').textContent='对应 '+refs.length+' 个字形 · 第 '+ids.map(id=>doc().groups.findIndex(g=>g.id===id)+1).join('、')+' 组；蓝圈仅用于对照，不修改字形。';
    $('siren-location-groups').replaceChildren();
    if(ids.length>1)for(const id of ids){const index=doc().groups.findIndex(g=>g.id===id);$('siren-location-groups').append(button('第 '+(index+1)+' 组',()=>focusReferences(located,id),id===locationGroupId));}
  }
  function focusReferences(refs,groupId=refs[0]?.groupId){
    const index=doc().groups.findIndex(g=>g.id===groupId),ref=refs.find(p=>p.groupId===groupId);if(index<0||!ref)return;
    if(groupIndex!==index)resetViewport();groupIndex=index;selectItem(ref.itemId);located=refs;locationGroupId=groupId;reviewFocus={groupId,itemId};render();
  }
  function linkItem(){
    if(mode!=='review'||!item())return;located=[{groupId:g().id,itemId}];locationGroupId=g().id;reviewFocus={groupId:g().id,itemId};renderLocation();
    for(const [id,projection] of [['siren-raw',rawProjection],['siren-formatted',formattedProjection]]){
      const ranges=R.ranges(projection,located);if(ranges.length)$(id).setSelectionRange?.(Math.min(...ranges.map(r=>r.start)),Math.max(...ranges.map(r=>r.end)));
    }draw();
  }
  function locateText(field,formatted){
    if(mode!=='review'||scanBusy||loadingImport)return;
    const projection=formatted?formattedProjection:rawProjection;
    if(!projection||projection.text!==field.value){clearLocation();$('siren-location').hidden=false;$('siren-location-preview').hidden=true;$('siren-location-groups').replaceChildren();$('siren-location-review').disabled=true;$('siren-location-status').textContent='文字内容已变化，无法可靠定位；请重新生成分词建议或查看逐字原文。';return;}
    const refs=R.locate(projection,field.selectionStart,field.selectionEnd,formatted);if(!refs.length){clearLocation();draw();return;}
    focusReferences(refs);
  }
  function drawStrip(canvas,maxSide=8192,groups=doc().groups){
    const tileContext=tile.getContext('2d',{willReadFrequently:true});
    if(!tileContext)throw Error('无法生成螺旋图片。');
    const bounds=groups.map(group=>{
      const signature=viewKey(group),cached=stripBounds.get(group);if(cached?.signature===signature)return cached.bounds;
      paint(tileContext,group,{review:false,transparent:true});const bounds=SirenStrip.inkBounds(tileContext.getImageData(0,0,600,600));stripBounds.set(group,{signature,bounds});return bounds;
    });
    const layout=SirenStrip.layout(bounds,{maxSide});canvas.width=layout.width;canvas.height=layout.height;
    const ctx=canvas.getContext('2d');if(!ctx)throw Error('图片太长，无法分配画布。');
    ctx.fillStyle='#ffffff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.save();ctx.scale(layout.scale,layout.scale);
    groups.forEach((group,i)=>{const p=layout.items[i];paint(tileContext,group,{review:false,transparent:true});ctx.drawImage(tile,p.sx,p.sy,p.width,p.height,p.x,p.y,p.width,p.height);});ctx.restore();return layout;
  }
  function button(text,action,pressed){const b=document.createElement('button');b.type='button';b.textContent=text;if(pressed!==undefined)b.setAttribute('aria-pressed',String(pressed));b.addEventListener('click',action);return b;}
  function renderGroups(){
    const container=$('siren-groups'),ids=new Set(doc().groups.map(g=>g.id));for(const id of groupViews.keys())if(!ids.has(id))groupViews.delete(id);
    if(!ids.size){container.replaceChildren();return;}
    if(mode==='review'&&!reviewOpen)return;
    const result=reading(),buttons=[];
    doc().groups.forEach((group,index)=>{
      let view=groupViews.get(group.id);
      if(!view){const id=group.id,b=button('',()=>{const index=doc().groups.findIndex(g=>g.id===id);if(index<0)return;groupIndex=index;selectItem();clearLocation();resetViewport();render();});
        const mini=document.createElement('canvas'),caption=document.createElement('span');mini.width=160;mini.height=160;b.append(mini,caption);view={button:b,mini,caption,signature:null};groupViews.set(id,view);}
      const signature=mode+'|'+viewKey(group)+'|'+(mode==='review'?imageKey(group.image):0);
      if(view.signature!==signature){const c=view.mini.getContext('2d');c.save();c.setTransform(160/600,0,0,160/600,0,0);paint(c,group);c.restore();view.signature=signature;}
      view.button.setAttribute('aria-pressed',String(index===groupIndex));view.caption.textContent=(index+1)+' · '+(result.groups[index]||'空');view.button.title='第'+(index+1)+'组：'+(result.groups[index]||'空');buttons.push(view.button);
    });
    if(container.children.length!==buttons.length||buttons.some((b,i)=>container.children[i]!==b))container.replaceChildren(...buttons);
  }
  function renderFields(){
    const current=item(),group=g(),entries=group?row(group):[],index=entries.findIndex(e=>e.item.id===itemId),metric=entries[index],locked=!!current?.positionLocked,groupLocked=group?.items.some(i=>i.positionLocked);
    $('siren-selection').textContent=current?(metric.at===null?'未定位':((entries.some(e=>e.at===null)?'已定位相对':'')+'第'+(index+1)+'项'))+'：'+(current.letter||'待确认')+'。'+(metric.reason||('首交点在大螺旋路径 '+(metric.at/metric.total*100).toFixed(1)+'% 处，'+(mode==='review'?(current.contact?'人工标记。':'基于拟合笔画，需复核。'):'共 '+metric.hits.length+' 处相交。'))):'先添加或选择一个小螺旋。';
    if(metric?.orderSensitive)$('siren-selection').textContent+=' 读序对细微移动敏感，请核对最内侧交点。';
    if(metric?.contactRecovered)$('siren-selection').textContent+=' 已按大螺旋实际笔画宽度恢复靠内接触，仍建议对照原图复核。';
    $('siren-key-add').checked=!current;$('siren-key-replace').checked=!!current;$('siren-key-replace').disabled=!current;
    for(const name of ['radius','angle','rotation']){
      const el=$('siren-'+name);el.disabled=!current||locked;
      const value=current?Math.round((name==='radius'?C.radius(group,current):name==='angle'?C.angle(group,current):C.displayRotation(group,current))*10)/10:0;
      if(document.activeElement!==el||name==='rotation'&&current?.rotationMode!=='manual')el.value=current?String(value):'';
      const slider=$('siren-'+name+'-slider');slider.disabled=!current||locked||name==='rotation'&&current.rotationMode!=='manual';if(name==='radius')slider.max=group&&current?maxRadius(group,current?C.angle(group,current):0):850;slider.value=value;
    }
    $('siren-rotation').readOnly=current?.rotationMode!=='manual';$('siren-rotation-mode').disabled=!current||locked;$('siren-rotation-mode').textContent=current?.rotationMode==='manual'?'可调':'自动';$('siren-rotation-mode').setAttribute('aria-pressed',String(current?.rotationMode==='manual'));
    $('siren-contact').disabled=!current||locked;$('siren-contact').hidden=mode!=='review';
    $('siren-delete-recognized').disabled=!current;$('siren-delete-recognized').hidden=mode!=='review';
    $('siren-contact').textContent=contactMode?'请点击最内侧交点（再点按钮可取消）':'标记最内侧交点';
    $('siren-open-add').disabled=!group||group.items.length>=6;
    const sizeField=$('siren-base-size');sizeField.disabled=!group||groupLocked;if(document.activeElement!==sizeField)sizeField.value=group?(group.baseSize??500):'';
    $('siren-base-size-slider').disabled=!group||groupLocked;$('siren-base-size-slider').value=group?.baseSize??500;
    $('siren-group-prev').disabled=!group||groupIndex===0;$('siren-group-next').disabled=!group||groupIndex===doc().groups.length-1;
    $('siren-delete-group').disabled=!group;
    $('siren-undo').disabled=!history[mode].length;
    $('siren-group-label').textContent=group?'第'+(groupIndex+1)+'组 · '+group.items.length+'/6':'请先载入图片并自动匹配';
    if(!drag?.saved){
      $('siren-items').replaceChildren();
      if(group)entries.forEach((e,n)=>{
        const selected=e.item.id===itemId,b=button((e.at===null?'未定位':n+1)+' '+(e.item.letter||'?')+(e.item.manualAdded?' · 人工':'')+(e.item.positionLocked?' · 锁定':''),()=>{selectItem(e.item.id);renderFields();linkItem();draw();setPrecisionOpen(true,{focus:true,origin:'items'});},selected);
        b.setAttribute('aria-haspopup','dialog');b.setAttribute('aria-controls','siren-precision-panel');b.setAttribute('aria-expanded',String(selected&&!$('siren-precision-panel').hidden));
        if(e.item.manualAdded)b.className='siren-manual-item';$('siren-items').append(b);
      });
    }
    renderKeyboardAngle();renderMatch();renderOverlap();if(!drag?.saved){renderPending();renderSource();}renderViewport();
  }
  function renderMatch(){
    const token=item();$('siren-match-review').hidden=!token;
    if(!token){matchToken=null;matchSignature='';$('siren-match-candidates').replaceChildren();return;}
    const metric=row(g()).find(e=>e.item.id===token.id),reset=$('siren-reset-position');
    $('siren-position-lock').textContent=token.positionLocked?'解锁位置':'锁定位置';$('siren-position-lock').setAttribute('aria-pressed',String(!!token.positionLocked));
    reset.hidden=mode!=='review'||metric?.at!==null&&!!token.fit;reset.disabled=!!token.positionLocked||!C.canReset(g(),token);reset.title=token.positionLocked?'请先解锁':!token.resetPose?'旧记录无原位，请重新匹配本组':!C.canReset(g(),token)?'大螺旋校准已改变，请重新匹配本组':'恢复最近一次识别或候选位置';
    $('siren-match-status').textContent=token.fit?(token.letter||'待确认')+' · 笔画匹配 '+(token.fit.score*100).toFixed(1)+'（非正确率）'+(token.fit.method==='joint-pixel'?' · 候选按整组核验排序':''):(token.letter||'待确认')+(metric?.at===null?' · 未定位':'');
    const signature=JSON.stringify([token.positionLocked,token.fit]);
    if(matchToken===token&&matchSignature===signature)return;matchToken=token;matchSignature=signature;$('siren-match-candidates').replaceChildren();
    if(!token.fit)return;
    for(const candidate of token.fit.candidates){
      const caption=candidate.letter+' · '+(candidate.score*100).toFixed(1);
      const b=button('',()=>{
        if(token.positionLocked)return;
        remember();const candidates=token.fit.candidates,method=token.fit.method;Object.assign(token,{letter:candidate.letter,x:candidate.x,y:candidate.y,size:candidate.size,contact:null,fit:{rotation:candidate.rotation,score:candidate.score,candidates,...(method?{method}:{})}});C.orient(g(),token);C.rememberPose(g(),token,true);keyboardPoint={x:token.x,y:token.y};showKeyboard(false);changed();note('已采用 '+candidate.letter+'。');
      });
      const preview=document.createElement('span');preview.className='siren-candidate-preview';
      const img=document.createElement('img');img.src=assets.letters[candidate.letter].src;img.alt='';img.draggable=false;
      img.style.transform='rotate('+candidate.rotation+'deg)';preview.append(img);
      const label=document.createElement('span');label.textContent=caption;
      b.className='secondary siren-match-candidate';b.disabled=!!token.positionLocked;b.append(preview,label);
      b.title=candidate.letter+'，拟合朝向 '+Math.round(candidate.rotation*10)/10+'°';
      b.setAttribute('aria-label','采用候选 '+candidate.letter+'，匹配度 '+(candidate.score*100).toFixed(1)+'，拟合朝向 '+Math.round(candidate.rotation*10)/10+'度');
      $('siren-match-candidates').append(b);
    }
  }
  function renderFormatted(){
    const s=draft().state();if(document.activeElement!==$('siren-formatted'))$('siren-formatted').value=s?.value||'';
    $('siren-formatted').readOnly=false;$('siren-format-status').textContent=s?.error||(incomplete()?'有未定位项，整理结果可能缺字。':'');
    $('siren-copy-formatted').disabled=!s||!!s.error||!s.value.trim();
    formattedProjection=s&&!s.error&&rawProjection?R.project(rawProjection,draft().segmented(),s.value,SirenFormat.numbers):null;
    translation.sync(s?.value||'',!!s&&!s.error);renderTranslation(translation.state());
  }
  function renderReading(){
    const result=reading();$('siren-raw').value=result.text;
    rawProjection=R.source(doc(),analysis,C);
    if(mode==='review'&&result.text&&!draft().state())draft().generate(payload(),formatOptions());
    $('siren-reading-groups').textContent=(result.unplaced?'未定位：'+result.unplacedGroups.map(x=>'第'+(x.index+1)+'组 '+x.letters.join('、')).join('；'):'')+(result.ambiguous?' 部分字形顺序待确认。':'')+(result.orderSensitive?' '+result.orderSensitive+' 个字形的读序对细微位置变化敏感，请核对最内侧交点（第 '+result.orderSensitiveGroups.map(v=>v.index+1).join('、')+' 组）。':'');
    $('siren-copy-raw').disabled=!result.text;$('siren-format').disabled=!result.text;
    renderFormatted();
  }
  function render(){
    $('siren-title').textContent=mode==='generate'?'塞壬语生成':'塞壬语翻译';
    groupIndex=Math.min(groupIndex,Math.max(0,doc().groups.length-1));
    $('siren-generate-tools').hidden=mode!=='generate';$('siren-review-tools').hidden=mode!=='review';
    if(mode!=='generate'){$('siren-batch-panel').hidden=true;$('siren-batch-toggle').setAttribute('aria-expanded','false');}
    $('siren-export-png').disabled=!!drag;
    $('siren-overlay-label').hidden=mode!=='review';
    $('siren-mode-generate').setAttribute('aria-pressed',String(mode==='generate'));$('siren-mode-review').setAttribute('aria-pressed',String(mode==='review'));
    $('siren-stage-hint').textContent='拖动调整位置；红圈为首交点。';
    renderEntry();renderGroups();renderFields();renderReading();renderDemo();draw();scanControls(false);renderLocation();
  }
  function switchMode(next){if(!['generate','review'].includes(next))throw Error('未知塞壬语功能。');if(loadingImport||!ready)return;if(next===mode){render();return;}stopDemo(true);setPrecisionOpen(false);cancelScan();clearMissing();clearLocation();resetViewport();viewMode='view';reviewOpen=false;sourceTicket++;sourceLoading=false;selections[mode]=groupIndex;mode=next;groupIndex=selections[mode];selectItem();drag=null;translation.invalidate();$('siren-path').checked=mode==='review';render();}
  function pick(letter,fromKeyboard=false){
    try{
      if($('siren-keyboard-panel').hidden&&!(fromKeyboard&&item()))return;
      if(!g())throw Error(mode==='review'?'先载入图片并点击“开始识别”。':'请先添加大螺旋。');
      if($('siren-key-replace').checked){
        if(!item())throw Error('先选择要替换的小螺旋。');if(item().positionLocked)return;remember();C.invalidateFit(item());item().letter=letter;item().rotationMode??='auto';
        // Keep a manually corrected letter when resetting its position, without
        // reusing another letter's fit score or contact as evidence.
        if(item().resetPose){const p=item().resetPose;p.letter=letter;p.fit=null;p.contact=null;p.rotationMode=item().rotationMode;if(p.rotationMode==='manual')p.rotation=item().rotation;}
        showKeyboard(false);
      }
      else {if(g().items.length>=6)throw Error(mode==='review'?'本组已有6项，可先删除误识别项再添加。':'本组已有6个小螺旋，请先添加新的大螺旋。');remember();const added=C.add(g(),letter,pendingPoint);if(mode==='review')added.manualAdded=true;selectItem(null,true);keyboardPoint={x:added.x,y:added.y};}
      changed();note('已设置 '+letter+'。');
    }catch(error){note(error.message);}
  }
  function point(event,canvas,width=600,height=600){const r=canvas.getBoundingClientRect();if(width===600&&height===600)return R.point(event,r);return {x:Math.max(0,Math.min(width,(event.clientX-r.left)*width/r.width)),y:Math.max(0,Math.min(height,(event.clientY-r.top)*height/r.height))};}
  function nearest(p){return g()?.items.map(i=>({i,d:Math.hypot(i.x-p.x,i.y-p.y)})).filter(x=>x.d<Math.max(24,x.i.size*.45)).sort((a,b)=>a.d-b.d)[0]?.i;}
  function drawLens(p){
    const bg=backgrounds.get(g()?.image);if(!contactMode||!bg||!item()){$('siren-contact-lens').hidden=true;return;}
    const cv=$('siren-contact-lens-canvas'),ctx=cv.getContext('2d'),f=R.lensFrame(p,90),sx=bg.width/600,sy=bg.height/600;
    ctx.clearRect(0,0,300,300);ctx.drawImage(bg,f.x*sx,f.y*sy,f.size*sx,f.size*sy,0,0,300,300);
    const x=(p.x-f.x)*300/f.size,y=(p.y-f.y)*300/f.size;
    ctx.strokeStyle='#fff';ctx.lineWidth=5;ctx.beginPath();ctx.moveTo(x-18,y);ctx.lineTo(x+18,y);ctx.moveTo(x,y-18);ctx.lineTo(x,y+18);ctx.stroke();
    ctx.strokeStyle='#1768dc';ctx.lineWidth=2;ctx.stroke();ctx.beginPath();ctx.arc(x,y,9,0,Math.PI*2);ctx.stroke();$('siren-contact-lens').hidden=false;
  }
  stage.addEventListener('pointerdown',event=>{
    if(!ready||loadingImport||scanBusy||sourceLoading||!g()||event.button!==0||viewGesture||contactGesture||drag||deep?.drag)return;stopDemo(true);event.preventDefault();stage.focus({preventScroll:true});const p=point(event,stage);keyboardPoint=p;renderKeyboardAngle();
    if(deep){if(scanBusy)return;deep.drag={id:event.pointerId,start:p};deep.region=null;deep.preview=null;deep.candidates=[];$('siren-deep-candidates').replaceChildren();stage.setPointerCapture(event.pointerId);scanControls();draw();return;}
    if(contactMode&&item()){
      if(item().positionLocked)return;contactGesture={id:event.pointerId,group:g(),token:item(),point:p};stage.setPointerCapture(event.pointerId);drawLens(p);return;
    }
    const hit=nearest(p);
    if(mode==='review'&&viewMode==='view'){
      const wrap=$('siren-stage-wrap');
      if(hit){selectItem(hit.id);renderFields();linkItem();}else{selectItem();clearLocation();renderFields();draw();}
      viewGesture={id:event.pointerId,x:event.clientX,y:event.clientY,left:wrap.scrollLeft||0,top:wrap.scrollTop||0,group:g(),token:hit,moved:false,pan:true};stage.setPointerCapture(event.pointerId);return;
    }
    if(!hit){selectItem(null,!$('siren-keyboard-panel').hidden);clearLocation();pendingPoint=p;keyboardPoint=p;renderFields();draw();note('');return;}
    selectItem(hit.id);keyboardPoint=p;
    if(hit.positionLocked){viewGesture={id:event.pointerId,x:event.clientX,y:event.clientY,group:g(),token:hit,moved:false,pan:false};stage.setPointerCapture(event.pointerId);renderFields();linkItem();draw();return;}
    drag={id:event.pointerId,start:p,offset:{x:hit.x-p.x,y:hit.y-p.y},saved:false,analysis:geometry.analyze(g(),mode==='review')};stage.setPointerCapture(event.pointerId);renderFields();linkItem();draw();
  });
  stage.addEventListener('pointermove',event=>{
    if(contactMode){const p=point(event,stage);if(contactGesture?.id===event.pointerId)contactGesture.point=p;drawLens(p);return;}
    if(viewGesture?.id===event.pointerId){const gesture=viewGesture;if(Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)>5)gesture.moved=true;if(gesture.pan&&gesture.moved){const wrap=$('siren-stage-wrap');wrap.scrollLeft=gesture.left+gesture.x-event.clientX;wrap.scrollTop=gesture.top+gesture.y-event.clientY;}return;}
    if(deep?.drag){if(deep.drag.id===event.pointerId){updateDeepRegion(point(event,stage));draw();}return;}
    if(!drag||drag.id!==event.pointerId||!item()||item().positionLocked)return;const p=point(event,stage);
    if(!drag.saved&&Math.hypot(p.x-drag.start.x,p.y-drag.start.y)<2)return;
    if(!drag.saved){remember();drag.saved=true;}
    if(C.move(g(),item(),{x:p.x+drag.offset.x,y:p.y+drag.offset.y})){
      translation.invalidate();$('siren-format').disabled=true;$('siren-copy-formatted').disabled=true;$('siren-copy-raw').disabled=true;$('siren-translate').disabled=true;$('siren-export-png').disabled=true;
      keyboardPoint={x:item().x,y:item().y};renderFields();draw();note('');
    }
  });
  function finishDrag(event){
    if(contactGesture?.id===event.pointerId){
      const gesture=contactGesture;contactGesture=null;$('siren-contact-lens').hidden=true;
      if(event.type!=='pointerup'||!contactMode||g()!==gesture.group||item()!==gesture.token||item().positionLocked)return;
      const p=Number.isFinite(event.clientX)&&Number.isFinite(event.clientY)?point(event,stage):gesture.point,match=geometry.project(analysis(g())?.points||geometry.basePoints(g()),p);
      if(!match||match.distance>12){note('标记离参考路径过远，尚未保存；请先对齐路径或重新标记。');return;}
      remember();item().contact={x:p.x,y:p.y};contactMode=false;changed();note('已记录人工首交点，并重新计算语序；可撤销。');return;
    }
    if(viewGesture?.id===event.pointerId){
      const gesture=viewGesture;viewGesture=null;
      const moved=gesture.moved||Number.isFinite(event.clientX)&&Number.isFinite(event.clientY)&&Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)>5;
      if(event.type==='pointerup'&&!moved&&g()===gesture.group&&item()===gesture.token&&gesture.token)setPrecisionOpen(true,{focus:true,origin:'stage'});
      return;
    }
    if(deep?.drag?.id===event.pointerId){if(event.type==='pointerup'){if(Number.isFinite(event.clientX)&&Number.isFinite(event.clientY))updateDeepRegion(point(event,stage));}else deep.region=null;deep.drag=null;if(deep.region&&(deep.region.width<2||deep.region.height<2))deep.region=null;$('siren-deep-status').textContent=deep.region?'已框选中心范围，点击开始识别。':'请拖出至少2×2的框。';scanControls();draw();return;}if(drag&&event.pointerId===drag.id){
    if(event.type==='pointerup'&&Number.isFinite(event.clientX)&&Number.isFinite(event.clientY)&&item()){
      const p=point(event,stage);if(drag.saved||Math.hypot(p.x-drag.start.x,p.y-drag.start.y)>=2){if(!drag.saved){remember();drag.saved=true;}C.move(g(),item(),{x:p.x+drag.offset.x,y:p.y+drag.offset.y});}
    }
    const moved=drag.saved;drag=null;if(moved){changed();note('');}else if(event.type==='pointerup')setPrecisionOpen(true,{focus:true,origin:'stage'});else render();
  }}
  stage.addEventListener('pointerup',finishDrag);stage.addEventListener('pointercancel',finishDrag);stage.addEventListener('lostpointercapture',finishDrag);
  stage.addEventListener('pointerleave',()=>{if(!contactGesture)$('siren-contact-lens').hidden=true;});
  stage.addEventListener('keydown',event=>{
    if(closePrecisionKey(event))return;
    if(!ready||loadingImport||event.ctrlKey||event.metaKey||event.altKey||event.isComposing)return;
    if(/^[A-Za-z]$/.test(event.key)){if(mode==='review'&&viewMode==='view')return;event.preventDefault();pick(event.key.toUpperCase(),true);}
    else if(/^Arrow(Left|Right|Up|Down)$/.test(event.key)){event.preventDefault();moveSelection(/Left|Up/.test(event.key)?-1:1);}
    else if(event.key==='Escape'){selectItem();drag=null;changed();}
  });
  $('siren-key-add').addEventListener('change',()=>{if($('siren-key-add').checked){selectItem(null,true);renderFields();draw();}});
  $('siren-open-add').addEventListener('click',()=>{if(!g()||g().items.length>=6)return;const p=pendingPoint;selectItem();pendingPoint=p;keyboardPoint=p;showKeyboard(true);renderFields();draw();});
  $('siren-keyboard-close').addEventListener('click',()=>showKeyboard(false));
  $('siren-position-lock').addEventListener('click',()=>{if(!item()||drag)return;remember();item().positionLocked=!item().positionLocked;precisionEdit=null;contactMode=false;showKeyboard(false);changed();});
  $('siren-reset-position').addEventListener('click',()=>{if(!item()||item().positionLocked||!C.canReset(g(),item())||drag)return;remember();C.resetPosition(g(),item());keyboardPoint={x:item().x,y:item().y};showKeyboard(false);changed();note('已恢复识别位置。');});
  $('siren-precision-close').addEventListener('click',()=>setPrecisionOpen(false,{focus:true}));
  $('siren-precision-done').addEventListener('click',()=>setPrecisionOpen(false,{focus:true}));
  $('siren-review-toggle').addEventListener('click',()=>setReviewOpen(!reviewOpen));
  $('siren-source-toggle').addEventListener('click',()=>{sourceExpanded=!sourceExpanded;renderEntry();});
  for(const [id,value] of [['fit',1],['2',2],['4',4]])$('siren-zoom-'+id).addEventListener('click',()=>setZoom(value));
  for(const value of ['view','edit'])$('siren-'+value+'-mode').addEventListener('click',()=>{if(drag||deep?.drag)return;clearViewGesture();contactMode=false;viewMode=value;renderFields();});
  $('siren-view-overlay').addEventListener('click',()=>{$('siren-overlay').checked=!$('siren-overlay').checked;renderViewport();draw();});
  function moveSelection(delta){
    if(scanBusy||sourceLoading||loadingImport||drag||deep?.drag||!g()?.items.length)return;
    const entries=row(g()),at=entries.findIndex(e=>e.item.id===itemId),index=at<0?(delta<0?entries.length-1:0):(at+delta+entries.length)%entries.length;
    selectItem(entries[index].item.id);renderFields();linkItem();draw();
  }
  $('siren-item-prev').addEventListener('click',()=>moveSelection(-1));$('siren-item-next').addEventListener('click',()=>moveSelection(1));
  for(const [id,formatted] of [['siren-raw',false],['siren-formatted',true]])$(id).addEventListener('click',()=>locateText($(id),formatted));
  $('siren-location-close').addEventListener('click',()=>{clearLocation();draw();});
  $('siren-location-review').addEventListener('click',()=>{if(!located.length||scanBusy)return;focusReferences(located,locationGroupId);setReviewOpen(true);setPrecisionOpen(true,{focus:true,origin:'stage'});});
  $('siren-location-preview').addEventListener('click',event=>{
    if(scanBusy||loadingImport)return;const group=doc().groups.find(g=>g.id===locationGroupId);if(!group)return;
    const p=point(event,$('siren-location-preview')),token=group.items.map(i=>({i,d:Math.hypot(i.x-p.x,i.y-p.y)})).filter(v=>v.d<Math.max(24,v.i.size*.45)).sort((a,b)=>a.d-b.d)[0]?.i;
    if(token){focusReferences([{groupId:group.id,itemId:token.id}]);linkItem();setPrecisionOpen(true,{focus:true,origin:'stage'});}
  });
  document.addEventListener('click',event=>{
    if($('panel-siren').hidden||$('siren-precision-panel').hidden||drag)return;
    // Keep canvas gestures, glyph selection and all controls interactive.
    if(event.target.closest?.('#siren-precision-panel,button,a,input,select,textarea,summary,label,canvas'))return;
    setPrecisionOpen(false);
  });
  $('siren-batch-toggle').addEventListener('click',()=>{const open=$('siren-batch-panel').hidden;$('siren-batch-panel').hidden=!open;$('siren-batch-toggle').setAttribute('aria-expanded',String(open));if(open)$('siren-source-text').focus();});
  function maxRadius(group,deg){const rad=deg*Math.PI/180,dx=Math.cos(rad),dy=Math.sin(rad);return Math.max(0,Math.min(Math.abs(dx)<1e-9?850:(dx>0?600-group.cx:group.cx)/Math.abs(dx),Math.abs(dy)<1e-9?850:(dy>0?600-group.cy:group.cy)/Math.abs(dy)));}
  function adjust(name,el,sliding=false){
    if(!g()||name!=='base-size'&&(!item()||item().positionLocked)||name==='base-size'&&g().items.some(i=>i.positionLocked)||name==='rotation'&&item().rotationMode!=='manual')return;
    const v=Number(el.value);if(el.value===''||!Number.isFinite(v)||v<Number(el.min)||v>Number(el.max)){note('请输入控件范围内的数值。');el.blur();renderFields();return;}
    try{
      const next=item()?{...item()}:null;
      if(name==='radius'||name==='angle'){const angle=name==='angle'?v:C.angle(g(),next),radius=name==='radius'?v:C.radius(g(),next);C.polar(g(),next,sliding?Math.min(radius,maxRadius(g(),angle)):radius,angle);}
      if(name==='rotation'){next.rotation=C.normalize(v);next.contact=null;C.invalidateFit(next);}
      if(!sliding||precisionEdit!==name){remember();precisionEdit=sliding?name:null;}
      if(name==='base-size')C.resizeBase(g(),v);else{Object.assign(item(),next);C.invalidateFit(item());keyboardPoint={x:item().x,y:item().y};}
      changed();
    }catch(error){note(error.message);el.blur();renderFields();}
  }
  for(const name of ['radius','angle','rotation','base-size']){
    $('siren-'+name).addEventListener('change',()=>adjust(name,$('siren-'+name)));
    $('siren-'+name+'-slider').addEventListener('input',()=>adjust(name,$('siren-'+name+'-slider'),true));
    $('siren-'+name+'-slider').addEventListener('change',()=>{precisionEdit=null;});
  }
  $('siren-rotation-mode').addEventListener('click',()=>{if(!item()||item().positionLocked)return;remember();C.setRotationMode(g(),item(),item().rotationMode!=='manual');changed();});
  for(const id of ['siren-guides','siren-overlay','siren-path'])$(id).addEventListener('change',()=>{renderViewport();draw();});
  $('siren-contact').addEventListener('click',()=>{if(!item()||item().positionLocked)return;clearViewGesture();contactMode=!contactMode;pendingPoint=null;$('siren-guides').checked=true;$('siren-path').checked=true;render();});
  $('siren-add-group').addEventListener('click',()=>{try{if(doc().groups.length>=50)throw Error('最多50组，请分段保存。');remember();C.addGroup(doc());groupIndex=doc().groups.length-1;selectItem();changed();$('siren-groups').scrollLeft=$('siren-groups').scrollWidth;}catch(e){note(e.message);}});
  $('siren-delete-group').addEventListener('click',()=>{if(g()&&confirm('删除当前大螺旋及其全部小螺旋？可以撤销。')){remember();doc().groups.splice(groupIndex,1);selectItem();changed();}});
  $('siren-delete-recognized').addEventListener('click',()=>{if(mode!=='review'||!item()||drag)return;remember();g().items=g().items.filter(i=>i.id!==itemId);selectItem();changed();note('已移除所选小螺旋识别项；原始截图未改变，可撤销。');});
  for(const [id,delta] of [['siren-group-prev',-1],['siren-group-next',1]])$(id).addEventListener('click',()=>{const target=groupIndex+delta;if(target<0||target>=doc().groups.length)return;remember();[doc().groups[target],doc().groups[groupIndex]]=[doc().groups[groupIndex],doc().groups[target]];groupIndex=target;changed();});
  $('siren-undo').addEventListener('click',async()=>{
    if(!history[mode].length||loadingImport||drag)return;clearViewGesture();contactMode=false;cancelScan();clearMissing();
    const savedMode=mode,revision=revisions[mode],ticket=++importTicket,next=history[mode].peek();loadingImport=true;$('siren-tools').disabled=true;note('正在恢复撤销前的原图…');
    try{await withWorkImages(next,()=>{if(ticket!==importTicket||mode!==savedMode||revision!==revisions[mode])return;history[mode].pop();docs[mode]=next;selectItem();revisions[mode]++;changed();note('已撤销。');});}
    catch(error){if(ticket===importTicket)note('撤销失败，当前工作保持不变：'+error.message);}
    finally{if(ticket===importTicket){loadingImport=false;$('siren-tools').disabled=!ready;scanControls();renderFields();}}
  });
  $('siren-from-text').addEventListener('click',()=>{
    try{const next=C.fromText($('siren-source-text').value);for(const group of next.groups)if(!geometry.arrange(group))throw Error('当前字形组合无法自动排出可靠交点顺序，请改为逐字添加。');if(doc().groups.some(g=>g.items.length)&&!confirm('重新生成会替换当前生成画布。可撤销；原英文空格不会编码。继续？'))return;remember();docs.generate=next;groupIndex=0;selectItem();$('siren-batch-panel').hidden=true;$('siren-batch-toggle').setAttribute('aria-expanded','false');changed();note('已按交点顺序生成，并将所有大螺旋横向连续排列。空格不编码，可自由拖动修改。');}catch(e){note(e.message);}
  });
  $('siren-mode-generate').addEventListener('click',()=>switchMode('generate'));$('siren-mode-review').addEventListener('click',()=>switchMode('review'));
  // Pending order follows the current document and geometric reading order only.
  function reviewEntries(){
    return docs.review.groups.flatMap((group,index)=>{
      const entries=C.ordered(group,typeof analysis==='function'?analysis(group):geometry?.analyze(group,true)),ties=new Set(),placed=entries.filter(e=>e.at!==null);
      for(let i=1;i<placed.length;i++)if(placed[i].at-placed[i-1].at<1){ties.add(placed[i].item.id);ties.add(placed[i-1].item.id);}
      return entries.map(e=>({group,index,item:e.item,reasons:[!e.item.letter?'字母待确认':null,e.at===null?'未定位':null,ties.has(e.item.id)?'交点同序待确认':null,e.orderSensitive?'读序敏感':null].filter(Boolean)}));
    });
  }
  function pendingEntries(){return mode==='review'?reviewEntries().filter(e=>e.reasons.length):[];}
  function sourcePoint(group,token){
    const frame=sourceRegions.get(group?.id)?.frame;
    if(!source||!frame||!token)return null;
    const p={x:frame.x+token.x*frame.scaleX,y:frame.y+token.y*frame.scaleY};
    return p.x>=0&&p.y>=0&&p.x<=source.width&&p.y<=source.height?p:null;
  }
  function renderPending(){
    $('siren-pending-tools').hidden=mode!=='review'||!doc().groups.length;if(mode!=='review')return;
    const entries=pendingEntries(),current=entries.find(e=>e.group.id===g()?.id&&e.item.id===itemId);
    $('siren-next-pending').disabled=!entries.length||scanBusy||!!drag||loadingImport;
    $('siren-pending-status').textContent=entries.length?'待复核 '+entries.length+' 项'+(current?' · 第 '+(entries.indexOf(current)+1)+' 项，第 '+(current.index+1)+' 组：'+current.reasons.join('、'):'')+(reviewFocus&&!sourcePoint(g(),item())?' · 无此项原图定位，已高亮编辑裁片':''):'没有 ?、未定位或读序敏感项；仍请核对原图有无漏字漏组。';
  }
  $('siren-next-pending').addEventListener('click',()=>{
    if(mode!=='review'||scanBusy||drag||loadingImport)return;
    const all=reviewEntries(),pending=all.filter(e=>e.reasons.length);if(!pending.length){renderPending();return;}
    const current=all.findIndex(e=>e.group.id===g()?.id&&e.item.id===itemId);
    const next=pending.find(e=>all.indexOf(e)>current)||pending[0];
    clearMissing();setReviewOpen(true);if(groupIndex!==next.index)resetViewport();groupIndex=next.index;selectItem(next.item.id);reviewFocus={groupId:g().id,itemId};render();linkItem();
    $('siren-groups').children[groupIndex]?.scrollIntoView?.({block:'nearest',inline:'nearest'});
    stage.focus({preventScroll:true});stage.scrollIntoView?.({block:'nearest'});
    const p=sourcePoint(g(),item()),canvas=$('siren-source-canvas'),wrap=$('siren-source-wrap');
    if(p){const rect=canvas.getBoundingClientRect();wrap.scrollTop=Math.max(0,p.y*rect.height/source.height-(wrap.clientHeight||0)/2);}
  });
  function renderSource(){
    const canvas=$('siren-source-canvas'),c=canvas.getContext('2d');if(!source)return;
    const marked=docs.review.groups.map((group,index)=>({index,region:sourceRegions.get(group.id)})).filter(v=>v.region);
    const focus=mode==='review'&&reviewFocus&&reviewFocus.groupId===g()?.id&&reviewFocus.itemId===itemId?sourcePoint(g(),item()):null;
    const key=marked.map(v=>v.index+':'+[v.region.x,v.region.y,v.region.width,v.region.height].join(',')).join('|')+JSON.stringify([focus,missing?.region,!!missing]);
    if(sourcePaintKey===key)return;sourcePaintKey=key;
    canvas.width=source.width;canvas.height=source.height;c.drawImage(source,0,0);
    const scale=Math.max(1,source.width/700),lineWidth=2*scale,fontSize=16*scale;
    c.save();c.lineWidth=lineWidth;c.font='bold '+fontSize+'px sans-serif';c.textBaseline='top';
    for(const {index,region:r} of marked){
      c.strokeStyle='#1671bf';c.strokeRect(r.x,r.y,r.width,r.height);
      const label=String(index+1),w=c.measureText(label).width+8*scale,h=fontSize+6*scale;
      const x=Math.max(0,Math.min(source.width-w,r.x)),y=Math.max(0,Math.min(source.height-h,r.y));
      c.fillStyle='#1671bf';c.fillRect(x,y,w,h);c.fillStyle='#fff';c.fillText(label,x+4*scale,y+3*scale);
    }
    if(focus){c.strokeStyle='#b65606';c.lineWidth=3*scale;c.beginPath();c.arc(focus.x,focus.y,14*scale,0,Math.PI*2);c.stroke();c.beginPath();c.moveTo(focus.x-22*scale,focus.y);c.lineTo(focus.x+22*scale,focus.y);c.moveTo(focus.x,focus.y-22*scale);c.lineTo(focus.x,focus.y+22*scale);c.stroke();}
    if(missing?.region){const r=missing.region;c.fillStyle='#db861d22';c.fillRect(r.x,r.y,r.width,r.height);c.strokeStyle='#b65606';c.lineWidth=3*scale;c.strokeRect(r.x,r.y,r.width,r.height);}
    c.restore();
    $('siren-source-canvas').setAttribute('data-selecting',String(!!missing));
    $('siren-source-coverage').textContent=marked.length?'原图中已加入 '+marked.length+' 组，蓝框编号对应下方组序。请对照原图检查有无漏组；蓝框是检测范围，不是准确率。':'识别后会在原图标出本次加入的大螺旋范围；请核对数量与原图一致。';
  }
  async function loadSourceFile(file,{strict=false}={}){
    if(!file||!ready||loadingImport)return;setPrecisionOpen(false);cancelScan();clearMissing();reviewFocus=null;const ticket=++sourceTicket;sourceLoading=true;scanControls();let url;
    try{
      if(file.size>16*1024*1024||!(/^image\/(png|jpeg|webp)$/.test(file.type)||!file.type&&/\.(png|jpe?g|webp)$/i.test(file.name||'')))throw Error('请选择16MB以内的 PNG / JPG / WebP 图片。');
      url=URL.createObjectURL(file);const img=await image(url);if(ticket!==sourceTicket)return;
      if(img.width*img.height>24000000||img.width>12000||img.height>12000)throw Error('图片尺寸过大，请先裁小到2400万像素以内。');
      rawSource=img;source=img;photoState={quarterTurns:0,angle:0,equalize:false};$('siren-photo-status').textContent='';
      sourceExpanded=false;sourceRegions.clear();sourcePaintKey=null;renderSource();
      if(globalThis.BabelianPhotoPrep){
        try{
          const s=Math.min(1,320/Math.max(img.width,img.height)),probe=document.createElement('canvas');
          probe.width=Math.max(1,Math.round(img.width*s));probe.height=Math.max(1,Math.round(img.height*s));
          const pctx=probe.getContext('2d',{willReadFrequently:true});pctx.drawImage(img,0,0,probe.width,probe.height);
          const check=BabelianPhotoPrep.assess(pctx.getImageData(0,0,probe.width,probe.height));
          if(check.unevenLighting)$('siren-photo-status').textContent='检测到图片明暗分布不均，可展开“手机实拍预处理”开启均衡反光与阴影。';
        }catch(_){}
      }
      scanControls();$('siren-scan-status').textContent='图片已载入，点击“开始识别”。已有解读组保留。';note('图片仅在本机处理。');return true;
    }catch(e){if(ticket===sourceTicket)note(e.message);if(strict)throw e;}finally{if(url)URL.revokeObjectURL(url);if(ticket===sourceTicket){sourceLoading=false;scanControls();}}
  }
  $('siren-upload').addEventListener('click',()=>$('siren-image-file').click());
  $('siren-image-file').addEventListener('change',async event=>{await loadSourceFile(event.target.files[0]);event.target.value='';});
  $('siren-turn-left').addEventListener('click',()=>{if(!rawSource)return;photoState.quarterTurns=(photoState.quarterTurns+3)%4;applyPhotoPrep();});
  $('siren-turn-right').addEventListener('click',()=>{if(!rawSource)return;photoState.quarterTurns=(photoState.quarterTurns+1)%4;applyPhotoPrep();});
  $('siren-deskew-angle').addEventListener('input',()=>{const v=Number($('siren-deskew-angle').value)||0;$('siren-deskew-value').textContent=(v>0?'+':'')+v+'°';});
  $('siren-deskew-angle').addEventListener('change',()=>{if(!rawSource)return;photoState.angle=Number($('siren-deskew-angle').value)||0;applyPhotoPrep();});
  $('siren-illumination').addEventListener('change',()=>{if(!rawSource)return;photoState.equalize=$('siren-illumination').checked;applyPhotoPrep();});
  $('siren-photo-reset').addEventListener('click',()=>{if(!rawSource)return;photoState={quarterTurns:0,angle:0,equalize:false};applyPhotoPrep('已恢复原始图片。');});
  const acceptsPaste=()=>!$('panel-siren').hidden&&mode==='review'&&ready&&!loadingImport;
  document.addEventListener('paste',event=>{
    if(!acceptsPaste())return;const file=[...(event.clipboardData?.items||[])].find(i=>i.kind==='file'&&/^image\/(png|jpeg|webp)$/.test(i.type))?.getAsFile();
    if(file){event.preventDefault();return loadSourceFile(file);}
  });
  $('siren-review-tools').addEventListener('dragover',e=>{if(acceptsPaste())e.preventDefault();});
  $('siren-review-tools').addEventListener('drop',e=>{if(!acceptsPaste())return;const file=[...(e.dataTransfer?.files||[])].find(f=>/^image\/(png|jpeg|webp)$/.test(f.type));if(file){e.preventDefault();loadSourceFile(file);}});
  $('siren-paste-image').addEventListener('click',async()=>{
    const ticket=sourceTicket;
    try{if(!navigator.clipboard?.read)throw Error('浏览器不支持按钮读取剪贴板，请使用 Ctrl+V 粘贴图片。');
      const entries=await navigator.clipboard.read();if(!acceptsPaste()||sourceTicket!==ticket)return;
      for(const entry of entries){const type=entry.types.find(t=>/^image\/(png|jpeg|webp)$/.test(t));if(type){const file=await entry.getType(type);if(acceptsPaste()&&sourceTicket===ticket)await loadSourceFile(file);return;}}
      throw Error('剪贴板中没有 PNG / JPG / WebP 图片，请先复制截图。');
    }catch(e){if(acceptsPaste()&&sourceTicket===ticket)note('无法读取剪贴板：'+e.message+' 也可用 Ctrl+V 或选择文件。');}
  });
  function sourceRegion(result,canvas,frame,region={x:0,y:0,width:source.width,height:source.height}){
    const base=result.base,ratioX=region.width/canvas.width,ratioY=region.height/canvas.height;
    const cx=region.x+base.cx*ratioX,cy=region.y+base.cy*ratioY,sizeX=base.size*ratioX,sizeY=base.size*ratioY;
    const x=Math.max(0,cx-sizeX*.65),y=Math.max(0,cy-sizeY*.65),right=Math.min(source.width,cx+sizeX*.65),bottom=Math.min(source.height,cy+sizeY*.65);
    return {x,y,width:Math.max(0,right-x),height:Math.max(0,bottom-y),base:{cx,cy,sizeX,sizeY},frame:{x:region.x+(frame.x-frame.dx/frame.scale)*ratioX,y:region.y+(frame.y-frame.dy/frame.scale)*ratioY,scaleX:ratioX/frame.scale,scaleY:ratioY/frame.scale}};
  }
  function duplicateSource(region){
    // Compare source coordinates, never PNG identity: repeated glyph pictures can
    // be distinct groups. Stored base positions survive later manual edits.
    const candidate=region.base;
    return docs.review.groups.find(group=>{
      const previous=sourceRegions.get(group.id)?.base;if(!previous)return false;
      const dx=(candidate.cx-previous.cx)/Math.max(8,Math.min(candidate.sizeX,previous.sizeX)),dy=(candidate.cy-previous.cy)/Math.max(8,Math.min(candidate.sizeY,previous.sizeY));
      return Math.hypot(dx,dy)<.45;
    });
  }
  function clearMissing(){
    const running=missing?.running;missing=null;
    $('siren-missing-panel').hidden=true;$('siren-missing-preview').hidden=true;
    $('siren-missing-toggle').setAttribute('aria-expanded','false');$('siren-source-canvas').setAttribute('data-selecting','false');
    if(running)cancelScan();
  }
  function missingCurrent(job){return missing===job&&source===job.source&&sourceTicket===job.sourceTicket&&mode==='review'&&doc()===job.target&&revisions.review===job.revision&&!loadingImport&&!sourceLoading;}
  function updateMissingRegion(p){
    const a=missing.drag.start,x=Math.floor(Math.min(a.x,p.x)+1e-7),y=Math.floor(Math.min(a.y,p.y)+1e-7);
    missing.region={x,y,width:Math.min(source.width,Math.ceil(Math.max(a.x,p.x)-1e-7))-x,height:Math.min(source.height,Math.ceil(Math.max(a.y,p.y)-1e-7))-y};
  }
  $('siren-missing-toggle').addEventListener('click',()=>{
    if(missing){clearMissing();scanControls();renderSource();return;}
    if(!ready||!source||scanBusy||sourceLoading||loadingImport||mode!=='review'||drag)return;
    if(doc().groups.length>=50){note('已达到50组，请分段保存。');return;}
    setPrecisionOpen(false);clearDeep();reviewFocus=null;contactMode=false;sourceExpanded=true;showKeyboard(false);
    missing={source,sourceTicket,target:doc(),revision:revisions.review,region:null,preview:null,drag:null,running:false};
    $('siren-missing-panel').hidden=false;$('siren-missing-toggle').setAttribute('aria-expanded','true');
    $('siren-missing-status').textContent='请在原图拖框，圈住一个漏掉的大螺旋及完整笔画。';scanControls();renderSource();
    $('siren-source-canvas').focus({preventScroll:true});$('siren-source-canvas').scrollIntoView?.({block:'nearest'});
  });
  const sourceCanvas=$('siren-source-canvas');
  sourceCanvas.addEventListener('pointerdown',event=>{
    if(!missing||scanBusy||sourceLoading||loadingImport||drag||event.button!==0)return;
    event.preventDefault();sourceCanvas.focus({preventScroll:true});sourceCanvas.setPointerCapture(event.pointerId);
    missing.drag={id:event.pointerId,start:point(event,sourceCanvas,source.width,source.height)};missing.region=null;missing.preview=null;$('siren-missing-preview').hidden=true;
    $('siren-missing-status').textContent='拖框只保留一个大螺旋，包含完整笔画和少量边距。';scanControls();renderSource();
  });
  sourceCanvas.addEventListener('pointermove',event=>{
    if(missing?.drag?.id!==event.pointerId)return;updateMissingRegion(point(event,sourceCanvas,source.width,source.height));renderSource();
  });
  function finishMissingRegion(event){
    if(missing?.drag?.id!==event.pointerId)return;
    if(event.type==='pointerup'&&Number.isFinite(event.clientX)&&Number.isFinite(event.clientY))updateMissingRegion(point(event,sourceCanvas,source.width,source.height));
    else if(event.type!=='pointerup')missing.region=null;
    missing.drag=null;const r=missing.region;if(r&&(r.width<24||r.height<24))missing.region=null;
    $('siren-missing-status').textContent=missing.region?'已框选 '+missing.region.width+' × '+missing.region.height+' 原图像素。点击识别，已有工作不会改变。':'框选已取消或范围太小；请重新圈住一个完整的大螺旋。';scanControls();renderSource();
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture'])sourceCanvas.addEventListener(type,finishMissingRegion);
  function cancelMissingKey(event){if(event.key==='Escape'&&missing){event.preventDefault();clearMissing();scanControls();renderSource();}}
  sourceCanvas.addEventListener('keydown',cancelMissingKey);
  document.addEventListener('keydown',event=>{if(!closePrecisionKey(event))cancelMissingKey(event);});
  $('siren-missing-close').addEventListener('click',()=>{clearMissing();scanControls();renderSource();});
  $('siren-missing-run').addEventListener('click',async()=>{
    if(!missing?.region||missing.drag||scanBusy||sourceLoading||loadingImport||mode!=='review'||drag)return;
    if(doc().groups.length>=50){$('siren-missing-status').textContent='已达到50组，请分段保存。';return;}
    const job=missing,ticket=++scanTicket;job.revision=revisions.review;job.target=doc();job.sourceTicket=sourceTicket;job.running=true;job.preview=null;scanBusy=true;$('siren-missing-preview').hidden=true;scanControls();
    $('siren-missing-status').textContent='仅识别框内漏组，尚未改变已有工作。';
    try{
      const input=scanImage('detect',job.region),results=await scan.run({image:input.image,templates,operation:'detect',limit:2});
      if(ticket!==scanTicket||!missingCurrent(job))return;
      if(!results.length)throw Error('框内未找到可靠的大螺旋。请包含完整笔画、留少量边距，或换用更清晰的图片。');
      if(results.length!==1)throw Error('框内包含多个大螺旋；请缩小范围，只圈住一个漏组。');
      let frame;const group=await scanResultGroup(results[0],input.canvas,false,value=>{frame=value;});
      if(ticket!==scanTicket||!missingCurrent(job))return;
      const region=sourceRegion(results[0],input.canvas,frame,job.region),duplicate=duplicateSource(region);
      if(duplicate)throw Error('该位置已对应第 '+(docs.review.groups.indexOf(duplicate)+1)+' 组，未重复添加。若要修改已有组，请选择该组后复核。');
      job.preview={group,region};const canvas=$('siren-missing-preview'),ctx=canvas.getContext('2d');canvas.width=600;canvas.height=600;paint(ctx,group,{guides:true,review:true});canvas.hidden=false;
      $('siren-missing-status').textContent='找到 1 组、'+group.items.length+' 个小螺旋，其中 '+group.items.filter(i=>!i.letter).length+' 个字母待确认。请对照候选与原图，确认这是漏组后再追加。';
    }catch(e){if(ticket===scanTicket&&missing===job)$('siren-missing-status').textContent=/大螺旋过多/.test(e.message)?'框内包含多个大螺旋；请缩小范围，只圈住一个漏组。':e.message;}
    finally{if(ticket===scanTicket){job.running=false;scanBusy=false;if(missing===job&&!missingCurrent(job)){$('siren-missing-status').textContent='识别期间工作或原图已变化，结果未应用；请重新框选补扫。';job.preview=null;}scanControls();}}
  });
  $('siren-missing-add').addEventListener('click',()=>{
    const job=missing;if(!job?.preview||scanBusy||drag)return;
    if(!missingCurrent(job)){job.preview=null;$('siren-missing-preview').hidden=true;$('siren-missing-status').textContent='工作或原图已变化，候选已失效；请重新补扫。';scanControls();return;}
    if(doc().groups.length>=50){$('siren-missing-status').textContent='已达到50组，请分段保存。';return;}
    if(duplicateSource(job.preview.region)){$('siren-missing-status').textContent='这一位置已在工作中，未重复添加。';job.preview=null;scanControls();return;}
    const unmapped=doc().groups.some(group=>!sourceRegions.has(group.id));
    if(unmapped&&!confirm('部分已有组没有当前原图定位，无法自动排除它们是否重复。请对照已有组与候选：确认这是缺失的一组，再追加？'))return;
    if(!missingCurrent(job))return;
    const {group,region}=job.preview;remember();groupIndex=doc().groups.length;doc().groups.push(group);sourceRegions.set(group.id,region);selectItem();changed();
    $('siren-scan-status').textContent='已补入第 '+(groupIndex+1)+' 组，原有各组、人工修改和顺序保持不变；可一次撤销。';note('');
  });
  function scanImage(operation,region=null){
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
    if(operation==='fit'){
      const bg=backgrounds.get(g()?.image);if(!bg)throw Error('当前组没有可用截图。');canvas.width=bg.width;canvas.height=bg.height;ctx.drawImage(bg,0,0,canvas.width,canvas.height);
    }else{
      if(!source||source.width<8||source.height<8)throw Error('请先粘贴或选择要识别的图片。');
      const r=region||{x:0,y:0,width:source.width,height:source.height},ratio=Math.min(1,3600/Math.max(r.width,r.height),Math.sqrt(12000000/(r.width*r.height)));
      canvas.width=Math.max(1,Math.round(r.width*ratio));canvas.height=Math.max(1,Math.round(r.height*ratio));
      ctx.drawImage(source,r.x,r.y,r.width,r.height,0,0,canvas.width,canvas.height);
    }
    return {canvas,image:ctx.getImageData(0,0,canvas.width,canvas.height)};
  }
  async function scanResultGroup(result,canvas,keepFrame,onFrame=()=>{}){
    const base=result.base;if(!base||!Number.isFinite(base.cx)||!Number.isFinite(base.cy)||!Number.isFinite(base.size))throw Error('识别返回了无效的位置。');
    // Defence at the result boundary too; imported/manual groups are untouched.
    const items=result.items.filter(p=>containsLocator(base,p));
    let x=0,y=0,width=canvas.width,height=canvas.height;
    if(!keepFrame){
      const points=[{x:base.cx,y:base.cy,size:base.size},...items];
      x=Math.max(0,Math.floor(Math.min(...points.map(p=>p.x-p.size*.78))));y=Math.max(0,Math.floor(Math.min(...points.map(p=>p.y-p.size*.78))));
      width=Math.min(canvas.width,Math.ceil(Math.max(...points.map(p=>p.x+p.size*.78))))-x;height=Math.min(canvas.height,Math.ceil(Math.max(...points.map(p=>p.y+p.size*.78))))-y;
    }
    if(width<8||height<8)throw Error('识别区域太小，请改用更清晰的截图。');
    const scale=(keepFrame?600:560)/Math.max(width,height),dx=(600-width*scale)/2,dy=(600-height*scale)/2;
    // Geometry remains in 600 logical units; retain extra source pixels for a
    // later rematch instead of repeatedly resampling a 600px saved thumbnail.
    const out=document.createElement('canvas'),resolution=Math.max(600,Math.min(1200,keepFrame?Math.max(width,height):Math.ceil(600/scale)));
    const group=C.group();
    // Keep the same logical frame while reducing a noisy crop that exceeds the
    // existing work-file limit. Re-fitting a square crop preserves its pixel size.
    for(const pixels of [...new Set([resolution,900,600])].filter(n=>n<=resolution)){
      out.width=pixels;out.height=pixels;const c=out.getContext('2d');c.scale(pixels/600,pixels/600);
      c.fillStyle='#fffdf7';c.fillRect(0,0,600,600);c.drawImage(canvas,x,y,width,height,dx,dy,width*scale,height*scale);
      group.image=out.toDataURL('image/png');if(group.image.length<=2800000)break;
    }
    if(group.image.length>2800000)throw Error('截图裁片过大，请使用背景更干净的图片。');
    await cropImage(group.image);
    group.cx=(base.cx-x)*scale+dx;group.cy=(base.cy-y)*scale+dy;group.baseSize=base.size*scale;group.baseRotation=C.normalize(base.rotation);
    const convert=p=>({letter:p.letter,x:(p.x-x)*scale+dx,y:(p.y-y)*scale+dy,size:p.size*scale,rotation:C.normalize(p.rotation),score:Math.max(0,Math.min(1,p.score))});
    for(const raw of items){
      const p=convert(raw),token=C.add(group,p.letter,{x:p.x,y:p.y});token.size=p.size;
      token.fit={rotation:p.rotation,score:p.score,candidates:raw.candidates.filter(p=>containsLocator(base,p)).slice(0,3).map(convert),...(raw.method==='joint-pixel'?{method:raw.method}:{})};
    }
    // Reuse the work-file validator before any new result can mutate existing work.
    const validated=C.decode({format:C.FORMAT,version:C.VERSION,mode:'review',groups:[group]}).groups[0];
    onFrame({x,y,scale,dx,dy});return validated;
  }
  function clearDeep(){const running=deep?.running;deep=null;$('siren-deep-panel').hidden=true;$('siren-deep-toggle').setAttribute('aria-expanded','false');$('siren-deep-candidates').replaceChildren();if(running)cancelScan();}
  function updateDeepRegion(p){const a=deep.drag.start;deep.region={x:Math.min(a.x,p.x),y:Math.min(a.y,p.y),width:Math.abs(a.x-p.x),height:Math.abs(a.y-p.y)};}
  $('siren-deep-toggle').addEventListener('click',()=>{
    if(!ready||scanBusy||loadingImport||mode!=='review'||!g()?.image)return;
    if(deep){clearDeep();draw();return;}
    setPrecisionOpen(false);contactMode=false;showKeyboard(false);const t=item();
    const region=t?{x:Math.max(0,t.x-24),y:Math.max(0,t.y-24),width:Math.min(600,t.x+24)-Math.max(0,t.x-24),height:Math.min(600,t.y+24)-Math.max(0,t.y-24)}:null;
    deep={group:g(),itemId,revision:revisions.review,region,candidates:[],preview:null,running:false,drag:null};
    $('siren-deep-panel').hidden=false;$('siren-deep-toggle').setAttribute('aria-expanded','true');
    $('siren-deep-status').textContent=t?'已框住所选项中心，也可重新拖框。':'请在画布圈住待识别的小螺旋中心。';scanControls();draw();
  });
  $('siren-deep-close').addEventListener('click',()=>{clearDeep();scanControls();draw();});
  $('siren-deep-run').addEventListener('click',async()=>{
    if(!deep?.region||deep.drag||scanBusy||loadingImport||mode!=='review')return;
    const job=deep,ticket=++scanTicket;job.running=true;job.preview=null;job.candidates=[];scanBusy=true;scanControls();$('siren-deep-candidates').replaceChildren();
    try{
      const input=scanImage('fit'),scale=input.canvas.width/600;
      if(input.canvas.width!==input.canvas.height)throw Error('请先重新匹配本组，生成正方形校准裁片。');
      const base={cx:job.group.cx*scale,cy:job.group.cy*scale,size:job.group.baseSize*scale,rotation:job.group.baseRotation||0},region=Object.fromEntries(Object.entries(job.region).map(([k,v])=>[k,v*scale]));
      const result=await scan.run({operation:'deep',templates,image:input.image,base,region});
      if(ticket!==scanTicket||deep!==job||mode!=='review'||g()!==job.group||revisions.review!==job.revision)return;
      job.candidates=result.candidates.filter(p=>assets.letters[p.letter]&&[p.x,p.y,p.size,p.rotation,p.score].every(Number.isFinite)).map(p=>({...p,x:p.x/scale,y:p.y/scale,size:p.size/scale,rotation:C.normalize(p.rotation),score:Math.max(0,Math.min(1,p.score))})).filter(p=>containsLocator(g(),p)&&p.x>=0&&p.y>=0&&p.x<=600&&p.y<=600);
      for(const p of job.candidates){
        const b=button('',()=>{if(deep!==job||job.running)return;job.preview=p;$('siren-deep-status').textContent='预览 '+p.letter+' · 笔画覆盖 '+(p.score*100).toFixed(1)+'%（不是正确率）'+(p.passesCoverage?'':' · 低于常规覆盖门槛')+'；确认后才应用。';scanControls();draw();});
        const preview=document.createElement('span');preview.className='siren-candidate-preview';const img=document.createElement('img');img.src=assets.letters[p.letter].src;img.alt='';img.style.transform='rotate('+p.rotation+'deg)';preview.append(img);
        const label=document.createElement('span');label.textContent=p.letter+' · '+(p.score*100).toFixed(1);b.className='secondary siren-match-candidate';b.append(preview,label);$('siren-deep-candidates').append(b);
      }
      $('siren-deep-status').textContent=job.candidates.length?'点击候选预览；当前字母和位置尚未改变。':'此区域未找到符合几何约束的候选，可重画中心范围。';
    }catch(e){if(ticket===scanTicket&&deep===job)$('siren-deep-status').textContent=e.message;}
    finally{if(ticket===scanTicket){job.running=false;scanBusy=false;scanControls();}}
  });
  $('siren-deep-apply').addEventListener('click',()=>{
    const job=deep,p=job?.preview;if(!p||scanBusy||mode!=='review'||g()!==job.group||revisions.review!==job.revision)return;
    const existing=g().items.find(i=>i.id===job.itemId);if(existing?.positionLocked){note('请先解锁位置。');return;}
    if(!existing&&g().items.length>=6){note('本组已有6项，请先删除误识别项。');return;}
    try{
      const next=JSON.parse(JSON.stringify(g())),target=existing?next.items.find(i=>i.id===existing.id):C.add(next,p.letter,{x:p.x,y:p.y});
      const seen=new Set(),candidates=[p,...job.candidates].filter(c=>!seen.has(c.letter)&&seen.add(c.letter)).slice(0,3).map(c=>({letter:c.letter,x:c.x,y:c.y,size:c.size,rotation:c.rotation,score:c.score}));
      Object.assign(target,{letter:p.letter,x:p.x,y:p.y,size:p.size,contact:null,rotationMode:'auto',fit:{rotation:p.rotation,score:p.score,candidates}});if(!existing)target.manualAdded=true;
      C.orient(next,target);C.rememberPose(next,target,true);
      const validated=C.decode({format:C.FORMAT,version:C.VERSION,mode:'review',groups:[next]}).groups[0];
      const selectedId=validated.items[next.items.indexOf(target)].id;
      const sourceRegion=sourceRegions.get(g().id);if(sourceRegion)sourceRegions.set(validated.id,sourceRegion);
      remember();doc().groups[groupIndex]=validated;selectItem(selectedId);changed();note('已采用 '+p.letter+'；可撤销。');
    }catch(e){note(e.message);}
  });
  function previewCurrent(job){return scanPreview===job&&mode==='review'&&doc()===job.target&&source===job.source&&sourceTicket===job.imageTicket&&revisions.review===job.revision&&!loadingImport&&!sourceLoading;}
  function renderScanPreview(){
    const job=scanPreview,panel=$('siren-scan-preview');
    if(job&&!previewCurrent(job)){scanPreview=null;}
    panel.hidden=!scanPreview||!job.entries.size;
    if(panel.hidden){$('siren-preview-groups').replaceChildren();return;}
    $('siren-preview-status').textContent=(job.stopped?'已停止 · ':'识别中 · ')+'已完成 '+job.completed+' / '+(job.total||'?')+' 组'+(job.cached?' · 已复用 '+job.cached+' 组计算':'')+'；尚未加入工作。';
    $('siren-preview-keep').hidden=!job.stopped;$('siren-preview-keep').disabled=scanBusy;
    $('siren-preview-discard').hidden=!job.stopped;$('siren-preview-discard').disabled=scanBusy;
    $('siren-preview-groups').replaceChildren();
    for(const entry of [...job.entries.values()].sort((a,b)=>a.slot-b.slot)){
      const figure=document.createElement('figure'),canvas=document.createElement('canvas'),caption=document.createElement('figcaption');canvas.width=canvas.height=160;
      const ctx=canvas.getContext('2d');ctx.scale(160/600,160/600);paint(ctx,entry.group,{review:true});
      const text=C.read({mode:'review',groups:[entry.group]},group=>geometry.analyze(group,true)).text;
      caption.textContent='第 '+(entry.slot+1)+' 组 · '+(text||'空')+'（待复核）';figure.append(canvas,caption);$('siren-preview-groups').append(figure);
    }
  }
  function applyScanPreview(job,partial=false){
    if(!previewCurrent(job))throw Error('原图或工作已变化，预览未应用；请重新识别。');
    const entries=[...job.entries.values()].sort((a,b)=>a.slot-b.slot),added=entries.map(e=>e.group);
    if(!added.length)throw Error('没有已完成组可保留。');
    if(job.operation!=='fit'&&job.target.groups.length+added.length>50)throw Error('已达到50组，请分段保存。');
    const index=job.operation==='fit'?job.target.groups.indexOf(job.targetGroup):-1;if(job.operation==='fit'&&index<0)throw Error('原组已变化，请重新识别。');
    remember();
    if(job.operation==='fit'){
      const region=sourceRegions.get(job.targetGroup?.id);if(region)sourceRegions.set(added[0].id,region);job.target.groups[index]=added[0];groupIndex=index;
    }else{
      for(const e of entries)sourceRegions.set(e.group.id,sourceRegion(e.result,job.input.canvas,e.frame));
      groupIndex=job.target.groups.length;job.target.groups.push(...added);
    }
    scanPreview=null;sourcePaintKey=null;selectItem();reviewOpen=false;sourceExpanded=false;viewMode='view';resetViewport();$('siren-path').checked=true;$('siren-guides').checked=true;changed();
    const total=added.reduce((n,g)=>n+g.items.length,0),unknown=added.reduce((n,g)=>n+g.items.filter(i=>!i.letter).length,0);
    $('siren-scan-status').textContent=(partial?'已保留已完成部分，未完成组未加入。':'')+added.length+' 组 · '+total+' 个小螺旋 · '+unknown+' 个待确认。'+(job.cached?'复用 '+job.cached+' 组缓存计算。':'')+'请核对原图蓝框，确认大螺旋数量没有遗漏。';note('');
    $('siren-results').scrollIntoView?.({block:'start'});
  }
  $('siren-preview-keep').addEventListener('click',()=>{try{if(!scanBusy&&scanPreview?.stopped)applyScanPreview(scanPreview,true);}catch(e){note(e.message);renderScanPreview();}});
  $('siren-preview-discard').addEventListener('click',()=>{if(!scanBusy){scanPreview=null;renderScanPreview();}});
  async function runScan(operation,{strict=false}={}){
    if(!ready||loadingImport||scanBusy||sourceLoading||mode!=='review')return;
    if(operation==='fit'&&g()?.items.length&&!confirm('重新匹配会替换本组全部识别项（包括已锁定项）。原图保留，可撤销。继续？'))return;
    setPrecisionOpen(false);clearDeep();clearMissing();
    const target=doc(),targetGroup=g(),revision=revisions.review,imageTicket=sourceTicket,ticket=++scanTicket;
    const job={target,targetGroup,revision,imageTicket,source,operation,entries:new Map(),seen:new Set(),completed:0,total:0,cached:0,queue:Promise.resolve(),stopped:false};scanPreview=job;
    scanBusy=true;scanControls();$('siren-scan-status').textContent='正在本机匹配图形，可随时取消；尚未修改原有工作。';
    try{
      const input=scanImage(operation),limit=operation==='fit'?1:Math.min(20,50-target.groups.length);
      if(limit<1)throw Error('已达到50组，请分段保存。');
      job.input=input;
      const results=await scan.run({image:input.image,templates,operation,limit},{onGroup:p=>{
        job.queue=job.queue.then(async()=>{
          if(ticket!==scanTicket||!previewCurrent(job)||job.error)return;
          if(p.group.base){let frame;const group=await scanResultGroup(p.group,input.canvas,operation==='fit',value=>{frame=value;});
            if(ticket!==scanTicket||!previewCurrent(job))return;job.entries.set(p.index-1,{slot:p.index-1,group,frame,result:p.group});}
          job.seen.add(p.index-1);job.completed=job.seen.size;job.total=p.count;if(p.cached)job.cached++;renderScanPreview();
        }).catch(e=>{job.error=e;});
      }});
      await job.queue;if(job.error)throw job.error;
      if(ticket!==scanTicket)return;
      if(!results.length)throw Error('没有找到足够可靠的大螺旋。请使用更清晰的图片，或使用“补扫漏组”框选一个漏组。');
      if(job.entries.size!==results.length){job.entries.clear();for(let i=0;i<results.length;i++){let frame;const group=await scanResultGroup(results[i],input.canvas,operation==='fit',value=>{frame=value;});job.entries.set(i,{slot:i,group,frame,result:results[i]});}}
      if(ticket!==scanTicket||imageTicket!==sourceTicket||mode!=='review'||doc()!==target)return;
      if(revision!==revisions.review)throw Error('识别期间工作已被修改，本次结果未应用。请重新识别。');
      applyScanPreview(job);
    }catch(e){if(ticket===scanTicket){job.stopped=true;$('siren-scan-status').textContent=e.message;note(e.message);}if(strict)throw e;}
    finally{if(ticket===scanTicket){scanBusy=false;scanControls();}}
  }
  $('siren-auto-scan').addEventListener('click',()=>runScan('detect'));
  $('siren-fit-group').addEventListener('click',()=>runScan('fit'));
  $('siren-scan-cancel').addEventListener('click',()=>{const wasMissing=!!missing?.running;cancelScan({keepPreview:true});if(wasMissing)$('siren-missing-status').textContent='已取消补扫，原有解读未改变。';$('siren-scan-status').textContent='已取消，原有解读未改变。'+(scanPreview?.entries.size?'可保留已完成组，或放弃预览。':'');});
  async function copy(el){
    if(globalThis.BabelianHost?.copyText){note(await globalThis.BabelianHost.copyText(el.value,el)?'已复制。':'请手动复制已选中的文本。');return;}
    try{await navigator.clipboard.writeText(el.value);note('已复制。');}catch(_){el.focus();el.select();note(document.execCommand('copy')?'已复制。':'请手动复制已选中的文本。');}
  }
  $('siren-copy-raw').addEventListener('click',()=>copy($('siren-raw')));
  $('siren-format').addEventListener('click',()=>{if(draft().state()?.dirty&&!confirm('重新生成会替换手动修改的分词与标点。继续？'))return;clearLocation();draft().generate(payload(),formatOptions());$('siren-formatted').value=draft().state().value;translation.invalidate();renderFormatted();draw();});
  $('siren-formatted').addEventListener('input',()=>{clearLocation();if(!draft().state())draft().generate(payload(),formatOptions());draft().edit($('siren-formatted').value);renderFormatted();draw();});
  $('siren-copy-formatted').addEventListener('click',()=>{if(draft().state()&&!draft().state().error)copy($('siren-formatted'));});
  function renderTranslation(state){
    const current=draft().state(),can=!!current&&!current.error&&!!current.value.trim();
    $('siren-chinese').value=state.value;$('siren-copy-chinese').disabled=state.status!=='done';
    $('siren-translate').disabled=!can||!$('siren-translate-consent').checked||state.status==='busy';
    $('siren-translate-cancel').hidden=state.status!=='busy';
    $('siren-translate-status').textContent=state.error||(state.status==='busy'?'正在翻译'+(state.progress?' '+state.progress.done+'/'+state.progress.total:'')+'…':state.status==='done'?'已翻译当前整理英文；机翻不作为密码校准依据。':'');
  }
  $('siren-translate-toggle').addEventListener('click',()=>{const open=$('siren-translate-panel').hidden;$('siren-translate-panel').hidden=!open;$('siren-translate-toggle').setAttribute('aria-expanded',String(open));if(!open)translation.cancel();});
  $('siren-translate-consent').addEventListener('change',()=>{if(!$('siren-translate-consent').checked)translation.cancel();renderTranslation(translation.state());});
  $('siren-translate').addEventListener('click',()=>{const d=draft().state();if($('siren-translate-consent').checked&&d&&!d.error)translation.run(d.value);});
  $('siren-translate-cancel').addEventListener('click',()=>translation.cancel());$('siren-copy-chinese').addEventListener('click',()=>copy($('siren-chinese')));
  $('siren-export-png').addEventListener('click',async()=>{
    try{
      const groups=JSON.parse(JSON.stringify(doc().groups));if(!groups.length)throw Error('请先添加大螺旋。');if(drag)throw Error('请松手完成拖动后再导出。');
      const canvas=document.createElement('canvas');let blob=null,layout;
      for(const limit of [8192,4096,2048]){try{layout=drawStrip(canvas,limit,groups);blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(blob)break;}catch(_){blob=null;}}
      if(!blob)throw Error('图片导出失败，请保存工作后减少组数再试。');
      await BabelianHost.download(blob,'塞壬语螺旋.png');note('已导出全部 '+groups.length+' 组的横向整幅 PNG，无中心标记和字母标签。'+(layout.scale<1?'图像过长，已等比缩小为 '+layout.width+'×'+layout.height+'。':''));
    }catch(e){note(e.message);}
  });
  $('siren-save').addEventListener('click',async()=>{
    try{if(!ready||loadingImport)return;const savedMode=mode,savedRevision=revisions[mode],data=JSON.stringify(doc(),null,2);if(data.length>7500000)throw Error('工作文件过大，请将截图解读分段保存。');await BabelianHost.download(new Blob([data],{type:'application/json'}),'塞壬语-'+(savedMode==='generate'?'生成':'解读')+'工作.json');savedRevisions[savedMode]=savedRevision;note('已导出'+(savedMode==='generate'?'生成':'解读')+'模式的螺旋、逐字对应和裁片；整理英文与机翻请另行复制。');}catch(e){note(e.message);}
  });
  $('siren-load').addEventListener('click',()=>{if(ready&&!loadingImport)$('siren-work-file').click();});
  $('siren-work-file').addEventListener('change',async e=>{
    const file=e.target.files[0];if(!file)return;setPrecisionOpen(false);cancelScan();clearMissing();const ticket=++importTicket;loadingImport=true;$('siren-tools').disabled=true;
    try{
      if(file.size>8*1024*1024)throw Error('工作文件超过8MB。');const next=C.decode(JSON.parse(await file.text()));
      if(!confirm('载入将替换“'+(next.mode==='generate'?'生成':'解读')+'”模式的当前工作，可撤销。继续？'))return;
      await withWorkImages(next,()=>{if(ticket!==importTicket)return;
        mode=next.mode;remember();docs[mode]=next;groupIndex=0;selectItem();reviewOpen=false;viewMode='view';clearLocation();resetViewport();draft().clear();translation.invalidate();$('siren-path').checked=mode==='review';render();note('已载入：保留截图匹配参数及自动/可调朝向。旧版默认大小按原规则迁移，v1截图工作需补标首交点。巴别语存档不变。');});
    }catch(error){if(ticket===importTicket)note('载入失败：'+error.message);}finally{collectImages();if(ticket===importTicket){loadingImport=false;$('siren-tools').disabled=!ready;e.target.value='';scanControls();renderPending();}}
  });
  window.addEventListener('beforeunload',event=>{if(Object.keys(revisions).some(key=>revisions[key]!==savedRevisions[key])){event.preventDefault();event.returnValue='';}});
  const loaded=Promise.all([['base',assets.base],...Object.entries(assets.letters)].map(async([key,a])=>[key,await image(a.src)]))
    .then(entries=>{images=Object.fromEntries(entries);const masks={};templates={base:null,letters:{},path};for(const [letter,asset] of [['base',assets.base],...Object.entries(assets.letters)]){
      const canvas=document.createElement('canvas');canvas.width=asset.width;canvas.height=asset.height;const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(images[letter],0,0);const rgba=ctx.getImageData(0,0,canvas.width,canvas.height).data,alpha=new Uint8Array(canvas.width*canvas.height);for(let i=0;i<alpha.length;i++)alpha[i]=rgba[i*4+3];masks[letter]={width:canvas.width,height:canvas.height,alpha};
      const template={width:asset.width,height:asset.height,pivotX:asset.pivotX,pivotY:asset.pivotY,alpha};if(letter==='base')templates.base=template;else templates.letters[letter]=template;
    }geometry=SirenIntersections.prepare({base:assets.base,letters:assets.letters,path,masks});ready=true;$('siren-tools').disabled=false;
      for(const letter of 'ABCDEFGHIJKLMZYXWVUTSRQPON'){
        const b=button('',()=>pick(letter)),img=document.createElement('img');img.src=assets.letters[letter].src;img.alt='';keyboardImages.push(img);const label=document.createElement('span');label.textContent=letter;b.append(img,label);b.title='塞壬字母 '+letter;b.setAttribute('aria-label','塞壬字母 '+letter);$('siren-keyboard').append(b);
      }render();note('');
    }).catch(e=>note('塞壬语素材加载失败：'+e.message+' 请检查模块素材是否完整。'));
  return {setMode:switchMode,refresh:()=>{if(ready)render();},pause:()=>{const active=!$('panel-siren').hidden||!!drag||contactMode||!!deep||!!missing||!!scanPreview||scanBusy||located.length>0;stopDemo(true);setPrecisionOpen(false);cancelScan();scan.dispose?.();clearMissing();sourceTicket++;sourceLoading=false;translation.cancel();drag=null;contactMode=false;showKeyboard(false);if(ready&&active)changed();},ready:loaded,snapshot:()=>JSON.parse(JSON.stringify(doc()))};
}};
