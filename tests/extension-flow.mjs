import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// A fake Chrome surface and synthetic campus pages test the production worker without a profile or credentials.
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'web-learning-worker-'));
const library=path.join(tmp,'library');
fs.mkdirSync(library);
const state=path.join(tmp,'state');
const course='2026-2027-sample';
const origin='https://learn.tsinghua.edu.cn';
const home=origin+'/f/wlxt/index/course/student/';
const fileUrl=origin+'/f/wlxt/kj/sample?wlkcid='+course+'&sessionId=fixture';
const jobsUrl=origin+'/f/wlxt/kczy/sample?wlkcid='+course;
const noticeUrl=origin+'/f/wlxt/kcgg/sample?wlkcid='+course;
const documentFile=path.join(tmp,'sample.pdf');
const bytes=Buffer.from('%PDF-1.7\nSynthetic download used only for transport and archival verification.\n');
fs.writeFileSync(documentFile,bytes);
const previewFile=path.join(tmp,'preview.pdf');
const previewBytes=Buffer.from('%PDF-1.7\nA distinct synthetic lecture for the retry test.\n');
fs.writeFileSync(previewFile,previewBytes);
const zipFile=path.join(tmp,'HW2.zip');
const makeZip=spawnSync('python',['-c',"from zipfile import ZipFile; import sys; z=ZipFile(sys.argv[1], 'w'); z.writestr('HW2/README.txt','synthetic homework fixture'); z.close()",zipFile]);
assert.equal(makeZip.status,0,makeZip.stderr.toString());
const env={...process.env,WEB_LEARNING_STATE:state};
const exe=process.env.TEST_HOST||'python';
const sourceArgs=process.env.TEST_HOST?[]:['host.py'];

function invoke(args,input){
  const run=spawnSync(exe,[...sourceArgs,...args],{input,env,maxBuffer:5_000_000});
  assert.equal(run.status,0,run.stderr.toString());
  return run.stdout;
}
async function native(_name,value){
  const data=Buffer.from(JSON.stringify(value));
  const length=Buffer.alloc(4);length.writeUInt32LE(data.length);
  const raw=invoke(['chrome-extension://obkmnngonjngeokhldhnahfekfhjcmna/'],Buffer.concat([length,data]));
  assert.equal(raw.readUInt32LE(),raw.length-4);
  return JSON.parse(raw.subarray(4));
}
async function call(op,data){
  const result=await native('',{op,data});
  assert.equal(result.ok,true,result.error);
  return result.result;
}

function event(){const listeners=new Set();return {addListener:x=>listeners.add(x),removeListener:x=>listeners.delete(x),emit:(...args)=>[...listeners].map(f=>f(...args))};}
let nativeConnections=0;
function connectNative(){
  nativeConnections++;
  const onMessage=event(),onDisconnect=event();
  const child=spawn(exe,[...sourceArgs,'chrome-extension://obkmnngonjngeokhldhnahfekfhjcmna/'],{env});
  let buffer=Buffer.alloc(0);
  child.stdout.on('data',chunk=>{
    buffer=Buffer.concat([buffer,chunk]);
    while(buffer.length>=4&&buffer.length>=4+buffer.readUInt32LE()){
      const end=4+buffer.readUInt32LE();
      const response=JSON.parse(buffer.subarray(4,end));
      buffer=buffer.subarray(end);
      onMessage.emit(response);
    }
  });
  child.on('close',()=>onDisconnect.emit());
  return {onMessage,onDisconnect,disconnect:()=>child.stdin.end(),postMessage(value){
    if(value.op==='plan')plannedSources.push(...value.data.items.map(item=>item.source));
    const data=Buffer.from(JSON.stringify(value));
    const header=Buffer.alloc(4);header.writeUInt32LE(data.length);
    child.stdin.write(Buffer.concat([header,data]));
  }};
}
const message=event(), alarm=event(), toolbarClick=event(), suspend=event();
const tabs=new Map();
const storage={};let next=1;
function node(text,attrs={}){
  return {innerText:text,textContent:text,getClientRects:()=>[{}],getAttribute:k=>attrs[k],classList:{contains:()=>true}};
}
function anchor(text,href){return {...node(text),href,pathname:new URL(href).pathname};}
const downloads=[];
const plannedSources=[];
const visits=[];
const remoteId='sample-lecture';
let rejectPreview=false;
function completedDownload(id,filename){
  const url=origin+'/b/wlxt/kj/wlkc_kjxxb/student/downloadFile?wjid='+id;
  downloads.push({id:downloads.length+1,url,state:'complete',exists:true,filename});
}
const fileRow={...node('',{wjid:remoteId,filesize:bytes.length}),querySelector:s=>({' .spancolor':null,
  '.spancolor':node('第十二讲'),'.timess':node(new Date().toISOString().slice(0,10)+' 00:00:01'),'.fileType':node('pdf')}[s]),
  querySelectorAll:()=>[{...node('下载'),click:()=>completedDownload(remoteId,documentFile)}]};
const previewRow={...fileRow,getAttribute:key=>({wjid:'preview-lecture',filesize:previewBytes.length})[key],
  querySelector:s=>s==='.spancolor'?node('第十三讲预习'):fileRow.querySelector(s),
  querySelectorAll:()=>[{...node('下载'),click:()=>completedDownload('preview-lecture',previewFile)}]};
let includePreview=false;
const schoolLinks=[anchor('抽象代数(00001-0)',origin+'/f/wlxt/index/course/student/course?wlkcid='+course),
  anchor('课件',fileUrl),anchor('作业',jobsUrl),anchor('公告',noticeUrl)];
const jobDetail=origin+'/f/wlxt/kczy/detail?zyid=hw2';
const attachment=origin+'/b/wlxt/kczy/download?wjid=';
const jobRow={...node(''),closest:()=>({querySelectorAll:()=>['序号','作业题目','生效日期'].map(s=>node(s))}),
  querySelectorAll:s=>s==='td'?[node('2'),node('第二次作业'),node(new Date().toISOString().slice(0,10))]:[anchor('第二次作业',jobDetail)]};
const jobLinks=[anchor('题面.pdf',attachment+'pdf'),anchor('下载',attachment+'pdf'),
  anchor('HW2.zip',attachment+'zip'),anchor('下载',attachment+'zip')];
for(const link of jobLinks)link.parentElement={parentElement:{innerText:'20 KB'}};
const attachmentLabel={...node('作业附件'),childElementCount:0,
  parentElement:{innerText:'作业附件\n题面.pdf\nHW2.zip',querySelectorAll:()=>jobLinks}};
let includeHomework=false;
const summerCourse='2025-2026-summer';
const summerHome=origin+'/f/wlxt/index/course/student/course?wlkcid='+summerCourse;
const summerFiles=origin+'/f/wlxt/kj/sample?wlkcid='+summerCourse;
let historyPage=0;
const historyRow=(term,name,href)=>({cells:[null,{querySelector:()=>anchor(name,href)},node('所学课程'),node(term)]});
const historyRows=[
  [historyRow('2025-2026春季学期','春季课程',origin+'/f/wlxt/index/course/student/course?wlkcid=2025-2026-spring')],
  [historyRow('2025-2026夏季学期','C++程序设计实践',summerHome)]
];
const dom=(url)=>({body:{innerText:'退出登录'},
  querySelector(s){
    if(s==='#course1')return {querySelectorAll:()=>schoolLinks};
    if(s==='#profile0-tab')return node('2026-2027秋季学期课程');
    if(s==='#profile2-tab')return {click:()=>{historyPage=0;}};
    if(s==='#over #overtable')return {...node('历史学期'),querySelectorAll:()=>historyRows[historyPage],querySelector:()=>null};
    if(s==='#over #overtable_next')return {classList:{contains:()=>historyPage===1},click:()=>{historyPage++;}};
    return null;
  },
  getElementById(id){return url===summerHome && id==='wlxt_kj_wlkc_kjxxb'?anchor('课程文件',summerFiles):null;},
  querySelectorAll(s){
    if(includeHomework&&url===jobsUrl&&s==='tr')return [jobRow];
    if(includeHomework&&url===jobDetail&&s==='label,span,p,div,dt,th')return [attachmentLabel];
    if(s==='li[wjid]'&&[fileUrl,summerFiles].includes(url))return includePreview?[fileRow,previewRow]:[fileRow];
    if(s==='li[kjflid]'&&[fileUrl,summerFiles].includes(url))return [node('电子教案',{kjflid:'files'})];
    if(s==='.dataTables_info')return [node('暂无数据')];
    return [];
  }});
const extensionUrl='chrome-extension://test/';
const reportUrl=extensionUrl+'report.html';
const panelUrl=extensionUrl+'panel.html';
const activeWindows=[];
globalThis.chrome={runtime:{id:'test',getURL:name=>extensionUrl+name,
  getContexts:async()=>[...tabs.values()].filter(t=>t.url.startsWith(extensionUrl))
    .map(t=>({tabId:t.id,windowId:1,documentUrl:t.url})),
  onMessage:message,onInstalled:event(),onStartup:event(),onSuspend:suspend,sendNativeMessage:(name,request)=>{
    if(request.op==='plan')plannedSources.push(...request.data.items.map(item=>item.source));
    return native(name,request);
  },connectNative},
  action:{onClicked:toolbarClick},windows:{update:async(id,changes)=>activeWindows.push({id,...changes})},
  alarms:{onAlarm:alarm,get:async()=>true,create:async()=>{}},
  storage:{local:{get:async key=>structuredClone({[key]:storage[key]}),set:async delta=>Object.assign(storage,structuredClone(delta))}},
  tabs:{create:async({url,active=true})=>{const t={id:next++,url,active,status:'complete'};tabs.set(t.id,t);return t;},
    get:async id=>tabs.get(id),update:async(id,changes)=>{
      if(changes.url)visits.push(changes.url);
      return Object.assign(tabs.get(id),changes);
    },remove:async id=>tabs.delete(id)},
  scripting:{executeScript:async({target,world,func,args})=>{
    const tab=tabs.get(target.tabId);
    if(world==='MAIN'&&args[0]==='preview-lecture'&&rejectPreview){
      tab.downloadTrace=`${args[1]}:rejected:200`;
      return [{result:true}];
    }
    globalThis.document={...dom(tab.url),documentElement:{getAttribute:()=>tab.downloadTrace,setAttribute:(_key,value)=>{tab.downloadTrace=value;}}};
    globalThis.location=new URL(tab.url);
    return [{result:func(...args)}];
  }},
  downloads:{search:async({id,query=[]})=>downloads.filter(x=>id?x.id===id:query.every(word=>x.url.includes(word))),
    download:async({url})=>{
      const filename=new URL(url).searchParams.get('wjid')==='zip'?zipFile:documentFile;
      const id=downloads.length+1;downloads.push({id,state:'complete',exists:true,url,filename});return id;
    }}};

function popup(op,data={}){
  return new Promise(resolve=>message.emit({op,data},{id:'test',tab:{id:1},url:panelUrl},resolve));
}
async function reportPage(op,data={}){
  const response=await new Promise(resolve=>message.emit({op,data},{id:'test',tab:{id:1},url:`${reportUrl}?view=local`},resolve));
  assert.equal(response.error,undefined);
  return response.result;
}
async function awaitStatus(predicate){
  for(let i=0;i<160;i++){
    if(predicate(storage.status))return storage.status;
    await delay(60);
  }
  assert.fail(JSON.stringify(storage.status));
}
function mcpTool(name,args){
  const req=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})+'\n';
  const response=JSON.parse(invoke(['--mcp'],req).toString());
  assert.equal(response.result.isError,undefined,response.result.content[0].text);
  return JSON.parse(response.result.content[0].text);
}

// Exercise the actual host and local filesystem with synthetic school pages.
// Optional timing budgets are for local performance runs, not shared CI runners.
async function checkSelectedBatch(){
  const root=path.join(tmp,'batch');
  fs.mkdirSync(root);
  const ids=['a','b','c','d','e'].map(s=>'fixture-'+s);
  const links=ids.flatMap((id,i)=>[
    anchor('测试课程'+i+'(EX'+i+')',home+'course?wlkcid='+id),
    ...['课件','作业','公告'].map((name,n)=>anchor(name,origin+'/f/wlxt/test/'+n+'?wlkcid='+id))
  ]);
  const selected=['fixture-a-0','fixture-a-1','fixture-b-0','fixture-c-0'];
  const sizes=[180473,1557978,125245,60735];
  const day=new Date(Date.now()+8*3600_000).toISOString().slice(0,10);
  const filePath=id=>path.join(tmp,id+'.pdf');
  const pagesMs=Number(process.env.TEST_PAGE_MS||5);
  const transferMs=Number(process.env.TEST_TRANSFER_MS||10);
  const budget=Number(process.env.TEST_BUDGET_MS||0);
  const originalUpdate=chrome.tabs.update;
  chrome.tabs.update=async(id,changes)=>{
    if(changes.url)await delay(pagesMs);
    return originalUpdate(id,changes);
  };
  const originalCreate=chrome.tabs.create;
  const tabCounts=[];
  chrome.tabs.create=async opts=>{
    const tab=await originalCreate(opts);
    tabCounts.push(tabs.size-1);
    if(opts.url===home)await delay(pagesMs);
    return tab;
  };
  const transferred=[];
  chrome.downloads.download=async({url})=>{
    const id=new URL(url).searchParams.get('wjid');
    const index=selected.indexOf(id);
    assert.ok(index>=0,'unselected file download');
    const entry={id:downloads.length+1,url,state:'in_progress',filename:filePath(id)};
    downloads.push(entry);
    transferred.push(id);
    setTimeout(()=>{
      const content=Buffer.alloc(sizes[index],index+1);
      content.write('%PDF-1.7\n');
      fs.writeFileSync(entry.filename,content);
      Object.assign(entry,{state:'complete',exists:true});
    },transferMs);
    return entry.id;
  };
  function fixture(url){
    const base=dom(url);
    const parsed=new URL(url);
    const courseId=parsed.searchParams.get('wlkcid');
    const id=parsed.searchParams.get('zyid');
    const rows=Array.from({length:courseId===ids[4]?10:11},(_,i)=>{
      const key=courseId+'-'+i;
      const release=i<2||i===2&&courseId!==ids[4]?day:'2001-01-01';
      return {...jobRow,querySelectorAll:s=>s==='td'?[node('1'),node('作业 '+key),node(release)]:
        [anchor('作业 '+key,origin+'/f/wlxt/detail?zyid='+key)]};
    });
    return {...base,body:{innerText:'退出登录 暂无课件'},
      querySelector:s=>s==='#course1'?{querySelectorAll:()=>links}:base.querySelector(s),
      querySelectorAll(s){
        if(s==='tr'&&parsed.pathname==='/f/wlxt/test/1')return rows;
        if(s==='label,span,p,div,dt,th'&&id){
          const link=anchor('下载',attachment+id);
          const size=sizes[selected.indexOf(id)]||1024;
          link.parentElement={parentElement:{innerText:Math.ceil(size/1024)+' KB'}};
          return [{...attachmentLabel,parentElement:{innerText:'作业附件\n'+id+'.pdf',
            querySelectorAll:()=>[anchor(id+'.pdf',link.href),link]}}];
        }
        return base.querySelectorAll(s);
      }};
  }
  chrome.scripting.executeScript=async({target,func,args})=>{
    const url=tabs.get(target.tabId).url;
    globalThis.location=new URL(url);
    globalThis.document=fixture(url);
    return [{result:func(...args)}];
  };
  const courses=ids.map((id,i)=>({id,name:'测试课程'+i}));
  const rules=await call('infer',{root,courses});
  await call('config_save',{root,courses:rules,defaults:{period:'7'},confirmed:true});
  async function run(op,data,cold=false){
    const previous=storage.status?.reportId;
    const connects=nativeConnections;
    visits.length=plannedSources.length=tabCounts.length=0;
    const start=performance.now();
    const reply=await popup(op,data);
    assert.equal(reply.error,undefined);
    const done=await awaitStatus(s=>s?.reportId!==previous&&s?.state!=='running');
    const ms=Math.round(performance.now()-start);
    assert.equal(done.state,'done',done.error);
    assert.deepEqual(done.warnings,[]);
    assert.equal(tabs.size,1);
    assert.equal(nativeConnections-connects,cold?1:0,'reuse the local host rather than relaunching per file');
    const pages=visits.filter(url=>url.includes('zyid=')).length;
    console.log('timing',JSON.stringify({op,ms,elapsedMs:done.elapsedMs,pages,items:plannedSources.length,
      maxTabs:Math.max(...tabCounts),pagesMs,transferMs}));
    if(budget)assert.ok(ms<budget,op+' exceeds '+budget+' ms');
    return done;
  }
  const batchStart=performance.now();
  const preview=await run('run',{mode:'scan',filter:{period:'7'}});
  assert.equal(preview.planned.length,14);
  assert.equal(Math.max(...tabCounts),5);
  const sources=preview.planned.filter(x=>selected.includes(x.original.slice(0,-4))).map(x=>x.source);
  assert.equal(sources.length,4);
  const result=await run('approve',{id:preview.reportId,sources});
  const total=Math.round(performance.now()-batchStart);
  console.log('scan + approve (ms)',total);
  if(budget)assert.ok(total<budget,'combined scan and download exceeds '+budget+' ms');
  assert.deepEqual([...plannedSources].sort(),[...sources].sort());
  assert.deepEqual([...transferred].sort(),[...selected].sort());
  assert.equal(Math.max(...tabCounts),3);
  assert.equal(visits.filter(url=>url.includes('zyid=')).length,4);
  assert.equal(visits.filter(url=>url.includes('/test/')).length,3);
  assert.ok(result.results.every(x=>x.status==='archived'),JSON.stringify(result.results));
  for(const item of result.results)assert.deepEqual(fs.readFileSync(path.join(root,item.path)),fs.readFileSync(path.join(tmp,item.original)));
  suspend.emit();
  const again=await run('run',{mode:'scan',filter:{period:'7'}},true);
  assert.equal(again.results.filter(x=>x.status==='known').length,4);
  assert.equal(again.planned.length,10);
}

try {
  await import('../extension/worker.js');
  toolbarClick.emit();
  await delay(10);
  const dashboard=[...tabs.values()].find(t=>t.url===panelUrl);
  assert.ok(dashboard);
  dashboard.active=false;
  toolbarClick.emit();
  await delay(10);
  assert.equal([...tabs.values()].filter(t=>t.url===panelUrl).length,1);
  assert.equal(dashboard.active,true);
  assert.deepEqual(activeWindows,[{id:1,focused:true}]);
  dashboard.url=reportUrl+'?id=example';
  dashboard.active=false;
  toolbarClick.emit();
  await delay(10);
  assert.equal(dashboard.active,true);
  assert.equal(tabs.size,1);
  dashboard.url=panelUrl;
  const initial=(await popup('startup')).result;
  assert.match(initial.local.version,/^\d+\.\d+\.\d+$/);
  assert.equal(initial.config.confirmed,false);
  const schema=initial.schema;
  assert.ok(schema.kinds.includes('题目'));
  assert.ok(schema.kinds.includes('预习'));
  assert.deepEqual(schema.kind_groups.课件,['普通课件','预习','课堂笔记']);
  assert.ok(schema.extensions.includes('.pdf'));
  const online=(await popup('courses')).result;
  assert.equal(online.courses[0].name,'抽象代数');
  const rules=(await popup('infer',{root:library,courses:online.courses})).result;
  assert.equal(rules[course].rules['课件'].directory,'课件');
  const saved=await popup('config_save',{root:library,courses:rules,defaults:{period:'7'},confirmed:true,agent:true});
  assert.ok(saved.result.confirmed);
  assert.equal((await popup('startup')).result.config.root,saved.result.root);
  assert.equal(nativeConnections,1,'startup should reuse the process and read fresh settings');
  assert.equal((await popup('run',{mode:'sync'})).result.state,'running');
  const first=await awaitStatus(s=>s?.state==='done'||s?.state==='error');
  assert.equal(first.state,'done',first.error);
  assert.equal(first.results[0].status,'archived',JSON.stringify(first.results));
  assert.deepEqual(fs.readFileSync(path.join(library,first.results[0].path)),bytes);
  const firstReport=await reportPage('report_get',{id:first.reportId,focus:true});
  assert.equal(firstReport.items[0].path,first.results[0].path);
  assert.equal(firstReport.items[0].original,'sample.pdf');
  assert.equal(firstReport.report.state,'done');
  assert.match(firstReport.items[0].url,/kjxxid=sample-lecture/);
  assert.doesNotMatch(firstReport.items[0].url,/sessionId/);
  await reportPage('report_review',{id:first.reportId,reviewed:true});
  assert.ok((await reportPage('report_list')).reports[0].reviewed_at);
  const task=mcpTool('sync_courses',{courses:['抽象代数'],filter:{period:'7'}});
  await delay(50);
  alarm.emit({name:'web-learning-queue'});
  const second=await awaitStatus(s=>s?.state==='done'&&s.results[0]?.status==='known');
  assert.equal(downloads.length,1);
  assert.equal(second.results[0].path,first.results[0].path);
  await delay(100);
  const agentStatus=mcpTool('sync_status',{id:task.id});
  assert.equal(agentStatus.status,'done');
  const secondReport=await reportPage('report_get',{id:agentStatus.result.summary.report_id,focus:true});
  assert.equal(secondReport.report.options.origin,'agent');
  assert.equal(secondReport.counts.known,1);
  assert.equal(secondReport.items.length,0);
  assert.equal((await reportPage('report_get',{id:secondReport.report.id})).items[0].status,'known');
  includePreview=true;
  await popup('run',{mode:'scan',filter:{kinds:['预习']}});
  const previewOnly=await awaitStatus(s=>s?.state==='done'&&s.results.some(x=>x.title==='第十三讲预习'));
  assert.deepEqual(previewOnly.results.map(x=>[x.title,x.category,x.status]),[['第十三讲预习','预习','download']]);
  assert.equal(downloads.length,1);
  includePreview=false;
  const summerRoot=path.join(tmp,'2025-2026夏');
  fs.mkdirSync(path.join(summerRoot,'C++程序设计实践'),{recursive:true});
  const summer=await popup('courses',{root:summerRoot});
  assert.equal(summer.result?.semester,'2025-2026夏',summer.error);
  assert.deepEqual(summer.result.courses.map(c=>c.name),['C++程序设计实践']);
  const summerRules=(await popup('infer',{root:summerRoot,courses:summer.result.courses})).result;
  assert.equal(summerRules[summerCourse].local_exists,true);
  await popup('config_save',{root:summerRoot,semester:online.semester,courses:rules,confirmed:true});
  await popup('run',{mode:'sync'});
  const wrong=await awaitStatus(s=>s?.state==='error');
  assert.match(wrong.error,/重新读取目录和课程/);
  assert.equal((await reportPage('report_get',{id:wrong.reportId})).report.state,'error');
  assert.equal(downloads.length,1);
  await popup('config_save',{root:summerRoot,semester:summer.result.semester,courses:summerRules,confirmed:true});
  await popup('run',{mode:'sync'});
  const historical=await awaitStatus(s=>s?.state==='done'&&s.semester==='2025-2026夏');
  assert.equal(historical.results[0]?.status,'archived',JSON.stringify(historical));
  assert.equal(historical.results[0]?.path,'C++程序设计实践/课件/第十二讲.pdf');
  assert.equal(downloads.length,2);
  await popup('config_save',{root:library,semester:online.semester,courses:rules,confirmed:true});
  includePreview=true;
  rejectPreview=true;
  await popup('run',{mode:'sync',filter:{kinds:['预习']}});
  const failed=await awaitStatus(s=>s?.state==='done'&&s.results[0]?.status==='download_error');
  const failureReport=await reportPage('report_get',{id:failed.reportId});
  const failure=failureReport.items.find(item=>item.status==='download_error');
  assert.match(failure.error,/学堂的下载前置检查未通过/);
  assert.equal(failure.failure_stage,'download');
  assert.match(failure.browser_evidence,/Chrome 没有同课件编号/);
  assert.equal(downloads.length,2);
  rejectPreview=false;
  await reportPage('retry',{id:failed.reportId,sources:[failure.source]});
  const retried=await awaitStatus(s=>s?.state==='done'&&s.results[0]?.category==='预习'&&s.results[0]?.status==='archived');
  assert.equal(retried.results.length,1);
  assert.equal(downloads.length,3);
  const retryReport=await reportPage('report_get',{id:retried.reportId});
  assert.equal(retryReport.report.options.origin,'retry');
  assert.equal(retryReport.items.length,1);
  const {attachmentIdentity}=await import('../extension/learn.js');
  assert.notEqual(await attachmentIdentity(attachment+'pdf'),await attachmentIdentity(attachment+'zip'));
  assert.equal(await attachmentIdentity(attachment+'zip&token=random'),await attachmentIdentity(attachment+'zip'));
  includeHomework=true;
  rules[course].unpack_zip=true;
  await popup('config_save',{root:library,semester:online.semester,courses:rules,confirmed:true});
  await popup('run',{mode:'scan',filter:{kinds:['题目']}});
  const preview=await awaitStatus(s=>s?.state==='done'&&s.planned?.length===2);
  assert.equal(new Set(preview.planned.map(item=>item.source)).size,2);
  assert.equal(downloads.length,3);
  assert.ok(preview.planned.every(item=>item.target && !item.href && !item.body));
  const chosen=preview.planned.find(item=>item.original==='HW2.zip');
  assert.match(chosen.target,/作业\/.*\.zip$/);
  assert.match((await popup('approve',{id:'old',sources:[chosen.source]})).error,/重新预览/);
  visits.length=plannedSources.length=0;
  const beforeApproval=nativeConnections;
  assert.equal((await popup('approve',{id:preview.reportId,sources:[chosen.source]})).result.state,'running');
  const confirmed=await awaitStatus(s=>s?.state==='done'&&s.reportId!==preview.reportId);
  assert.equal(confirmed.results.length,1);
  assert.equal(nativeConnections-beforeApproval,0);
  assert.deepEqual(visits,[jobsUrl,jobDetail]);
  assert.deepEqual(plannedSources,[chosen.source]);
  const archived=confirmed.results[0];
  assert.equal(archived.status,'archived');
  assert.equal(archived.source,chosen.source);
  assert.equal(fs.readFileSync(path.join(library,archived.unpacked_path,'README.txt'),'utf8'),'synthetic homework fixture');
  assert.deepEqual(fs.readFileSync(path.join(library,archived.path)),fs.readFileSync(zipFile));
  await popup('run',{mode:'scan',filter:{kinds:['题目']}});
  const repeat=await awaitStatus(s=>s?.state==='done'&&s.reportId!==confirmed.reportId);
  assert.deepEqual(repeat.results.map(item=>item.status).sort(),['download','known']);
  assert.equal(downloads.length,4);
  // All fixtures, including the already archived lecture and the homework ZIP,
  // are newer than this historical window. No plan or file I/O is needed.
  visits.length=plannedSources.length=0;
  await popup('run',{mode:'scan',filter:{period:'custom',start:'2000-01-01',end:'2000-01-07',kinds:['课件','题目']}});
  const outside=await awaitStatus(s=>s?.state==='done'&&s.reportId!==repeat.reportId);
  assert.deepEqual(outside.results,[]);
  assert.deepEqual(outside.warnings,[]);
  assert.deepEqual(plannedSources,[]);
  assert.ok(visits.includes(jobsUrl)&&!visits.includes(jobDetail)&&!visits.includes(noticeUrl));
  assert.deepEqual((await reportPage('report_get',{id:outside.reportId})).counts,{});
  assert.equal(downloads.length,4);
  rules[course].enabled=false;
  await popup('config_save',{root:library,semester:online.semester,courses:rules,confirmed:true});
  await popup('run',{mode:'scan',courses:['抽象代数'],filter:{period:'30'}});
  const skipped=await awaitStatus(s=>s?.state==='done'&&s.reportId!==outside.reportId);
  assert.deepEqual(skipped.disabledCourses,['抽象代数']);
  assert.deepEqual(skipped.results,[]);
  assert.match((await reportPage('report_get',{id:skipped.reportId})).report.warnings[0],/课程已停用.*抽象代数/);
  assert.equal(downloads.length,4);
  await checkSelectedBatch();
  console.log('Chrome 按钮入口（模拟页面）→ 实际本机 Native Messaging → Windows 归档 → MCP 队列第二次运行去重：通过');
  console.log('从秋季切到夏季、查找历史分页课程、拦截错学期配置并归档：通过');
  console.log('同时发现 PDF 和 ZIP → 只下载选中的 ZIP → 保留原包、解压、增量去重：通过');
} finally {suspend.emit();fs.rmSync(tmp,{recursive:true,force:true});}
