'use strict';
const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');

const args=process.argv.slice(2);
if(args.length && (args.length!==2 || args[0]!=='--filter' || !args[1])){
  console.error('Usage: node scripts/run-browser-tests.cjs [--filter <substr>]');
  process.exit(2);
}
const directory=path.resolve(__dirname,'../tests');
const browserSuites=fs.readdirSync(directory).filter(name=>name.endsWith('-browser.cjs')).sort();
const suites=['smoke.cjs',...browserSuites].filter(name=>name.includes(args[1]||''));
if(!suites.length){
  console.error(`No browser suites match "${args[1]}".`);
  process.exit(1);
}

const failed=[];
const started=performance.now();
const secondsSince=start=>((performance.now()-start)/1000).toFixed(2)+'s';
for(const name of suites){
  console.log(`\nRunning ${name}`);
  const start=performance.now();
  const file=path.join(directory,name);
  const result=spawnSync(process.execPath,[file],{stdio:'inherit',env:process.env});
  if(result.error)console.error(result.error.message);
  if(result.status!==0){
    failed.push(name);
    console.error(`FAIL ${name} (${secondsSince(start)}, ${result.signal||'exit '+result.status})`);
  }else{
    console.log(`PASS ${name} (${secondsSince(start)})`);
  }
}
console.log(`\nBrowser suites: ${suites.length-failed.length} passed, ${failed.length} failed (${secondsSince(started)}).`);
if(failed.length){
  console.error('Failed suites:',failed.join(', '));
  process.exitCode=1;
}
