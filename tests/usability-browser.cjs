/* Real image advice/Worker/export-free UI checks; not unknown-image accuracy. */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.BROWSER_EXECUTABLE?{executablePath:process.env.BROWSER_EXECUTABLE}:{})});
 try{for(const width of [1400,390]){
  const page=await browser.newPage({viewport:{width,height:1000}}),errors=[],requests=[];page.on('pageerror',e=>errors.push(String(e)));page.on('dialog',d=>d.accept());await page.route(/^https?:/,r=>{requests.push(r.request().url());return r.abort();});
  await page.goto(pathToFileURL(path.resolve(__dirname,'../index.html')).href);await page.evaluate(()=>BABELIAN_APP.siren.ready);
  await page.locator('#language-open-babelian-translate').click();assert(!(await page.locator('#ocr-image-advice').isVisible()));assert(!(await page.locator('#ocr-location').isVisible()));
  const input=await page.evaluate(async()=>{
   const canvas=document.createElement('canvas');canvas.width=900;canvas.height=800;const c=canvas.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,900,800);c.fillStyle='#222';c.font='30px sans-serif';c.fillText('A PALACE ABOVE THE WATER',80,90);c.fillStyle='#999';c.fillRect(80,180,700,220);
   const rows=['hereisthepalace','thereforewater'];let right=0;
   for(let row=0;row<rows.length;row++){let x=100;for(const id of rows[row]){const a=BABELIAN_APP.assets.glyphs[id],img=new Image();img.src=a.src;await img.decode();const w=Math.round(a.width/a.height*44);c.drawImage(img,x,480+row*58,w,44);x+=w+1;}right=Math.max(right,x);}
   c.fillStyle='#222';c.font='20px sans-serif';c.fillText('An English footer outside the selected text.',80,730);return {src:canvas.toDataURL(),right};
  });
  const upload=async()=>{await page.locator('#ocr-file').setInputFiles({name:'public-generated-card.png',mimeType:'image/png',buffer:Buffer.from(input.src.split(',')[1],'base64')});await page.waitForFunction(()=>!document.getElementById('ocr-run').disabled);};
  await upload();let snapshot=await page.evaluate(()=>BABELIAN_APP.ocr.snapshot());assert(snapshot.crop.y>400&&snapshot.crop.y<480,JSON.stringify(snapshot.crop));assert(snapshot.crop.y+snapshot.crop.height>=582);assert(snapshot.crop.x<=100);assert(snapshot.crop.x+snapshot.crop.width>=input.right-2);assert(await page.locator('#ocr-revert-suggestion').isVisible());
  await page.locator('#ocr-revert-suggestion').click();assert.deepEqual((await page.evaluate(()=>BABELIAN_APP.ocr.snapshot())).crop,{x:0,y:0,width:900,height:800});await upload();
  const beforeStorage=await page.evaluate(()=>JSON.stringify({...localStorage}));await page.locator('#ocr-run').click();await page.waitForFunction(()=>!document.getElementById('ocr-results').hidden&&!document.getElementById('ocr-run').disabled,{},{timeout:120000});
  const raw=await page.locator('#ocr-output').inputValue();assert.equal(raw.replace(/\s/g,''),'hereisthepalacethereforewater');assert(!(await page.locator('#ocr-review').isVisible()));
  const before=await page.evaluate(()=>JSON.stringify(BABELIAN_APP.ocr.snapshot().result));
  await page.locator('#ocr-formatted').evaluate(n=>{const at=n.value.toLowerCase().indexOf('palace');if(at<0)throw Error(n.value);n.focus();n.setSelectionRange(at+2,at+2);n.click();});
  assert(await page.locator('#ocr-location').isVisible());assert(await page.locator('#ocr-location').evaluate(n=>n.previousElementSibling.id==='ocr-formatted'&&!!n.closest('#ocr-results')));assert(!(await page.locator('#ocr-review').isVisible()));assert.match(await page.locator('#ocr-location-status').textContent(),/6 个字形/);assert.equal(await page.evaluate(()=>document.activeElement.id),'ocr-formatted');assert.equal(await page.evaluate(()=>JSON.stringify(BABELIAN_APP.ocr.snapshot().result)),before);
  fs.mkdirSync(path.join(__dirname,'qa'),{recursive:true});await page.locator('#ocr-results').screenshot({path:path.join(__dirname,'qa/usability-word-location-'+width+'.png')});
  await page.locator('#ocr-location-review').click();assert(await page.locator('#ocr-review').isVisible());assert.equal(await page.evaluate(()=>JSON.stringify(BABELIAN_APP.ocr.snapshot().result)),before);await page.locator('#ocr-review-close').click();
  await page.locator('#ocr-formatted').evaluate(n=>{const at=n.value.indexOf('palace');n.setSelectionRange(at,at);n.click();});
  await page.locator('#ocr-location-preview').scrollIntoViewIfNeeded();
  const hit=await page.evaluate(()=>{const tokens=BABELIAN_APP.ocr.snapshot().result.lines[0].tokens,boxes=tokens.slice(9,15).map(t=>t.box),target=tokens[11].box,cv=document.getElementById('ocr-location-preview'),r=cv.getBoundingClientRect(),s=Math.min(r.width/cv.width,r.height/cv.height),x=Math.max(0,Math.min(...boxes.map(b=>b.x))-8),y=Math.max(0,Math.min(...boxes.map(b=>b.y))-8);return {x:r.left+(target.x+target.width/2-x)*s,y:r.top+(r.height-cv.height*s)/2+(target.y+target.height/2-y)*s};});
  await page.mouse.click(hit.x,hit.y);assert.equal((await page.evaluate(()=>BABELIAN_APP.ocr.snapshot())).selected.token,11);assert.equal(await page.evaluate(()=>JSON.stringify(BABELIAN_APP.ocr.snapshot().result)),before);await page.locator('#ocr-review-close').click();
  // Allowed punctuation edits keep source indices; changing a letter blocks them.
  await page.locator('#ocr-formatted').evaluate(n=>{n.value='! '+n.value;n.dispatchEvent(new Event('input',{bubbles:true}));const at=n.value.indexOf('palace');n.setSelectionRange(at,at);n.click();});assert.match(await page.locator('#ocr-location-status').textContent(),/6 个字形/);
  await page.locator('#ocr-formatted').evaluate(n=>{n.value=n.value.replace('palace','xxxxxx');n.dispatchEvent(new Event('input',{bubbles:true}));n.setSelectionRange(2,2);n.click();});assert(await page.locator('#ocr-location-review').isDisabled());assert(!(await page.locator('#ocr-location-preview').isVisible()));assert.equal(await page.evaluate(()=>JSON.stringify(BABELIAN_APP.ocr.snapshot().result)),before);
  await page.locator('#language-back').click();await page.locator('#language-open-siren').click();await page.locator('#siren-add-group').click();await page.locator('#siren-open-add').click();await page.locator('#siren-keyboard button[aria-label="塞壬字母 A"]').click();
  await page.locator('#siren-batch-toggle').click();await page.locator('#siren-source-text').fill('ABC');await page.locator('#siren-from-text').click();
  const doc=await page.evaluate(()=>JSON.stringify(BABELIAN_APP.siren.snapshot()));assert.equal(await page.locator('#siren-reading-demo').evaluate(n=>n.open),false);
  const waitForStep=step=>page.locator('#siren-reading-status').filter({hasText:`第 ${step} / 3 步`}).waitFor();
  await page.locator('#siren-reading-demo summary').click();await waitForStep(1);
  await page.locator('#siren-reading-next').click();await waitForStep(2);
  await page.locator('#siren-editor-area').screenshot({path:path.join(__dirname,'qa/usability-reading-demo-'+width+'.png')});
  await page.locator('#siren-reading-play').click();await waitForStep(3);
  assert.equal(await page.evaluate(()=>JSON.stringify(BABELIAN_APP.siren.snapshot())),doc);
  await page.locator('#siren-reading-demo summary').click();
  await page.locator('#siren-reading-play').filter({hasText:/^播放$/}).waitFor({state:'attached'});
  await page.locator('#language-back').click();await page.locator('#language-open-siren').click();assert.equal(await page.locator('#siren-reading-demo').evaluate(n=>n.open),false);assert.equal(await page.evaluate(()=>JSON.stringify({...localStorage})),beforeStorage);assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  fs.mkdirSync(path.join(__dirname,'qa'),{recursive:true});await page.screenshot({path:path.join(__dirname,'qa/usability-'+width+'.png'),fullPage:true});await page.close();console.log('PASS usability '+width+'px: real auto-selection/undo/image Worker, word-to-pixel links and edit invalidation, read-only Siren demo/navigation/stop, no state/network/error/overflow.');
 }}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
