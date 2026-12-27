import {HOME, LoginRequired, collect, discover, download, folderSemester, semesterKey, matchesCourseDownload, reuseAttachmentSource} from './learn.js';
import {dateRange} from './date-range.js';

const HOST = 'edu.tsinghua.web_learning_downloader';
const ALARM = 'web-learning-queue';
const REPORT_ACTIONS = ['report_list','report_get','report_review','retry'];
const WORKBENCH_ACTIONS = ['startup','config','filter_defaults','filter_schema','infer','config_save','pick_folder','courses','status','run','approve','retry','host_info','pending_summary','manual_classify'];
let active = false;
let startupInFlight;
let warmHost, warmTimeout;

async function openWorkbench(){
  const url=chrome.runtime.getURL('panel.html');
  const routes=new Set([url,chrome.runtime.getURL('report.html'),chrome.runtime.getURL('help.html')]);
  const contexts=await chrome.runtime.getContexts({contextTypes:['TAB']});
  const existing=contexts.find(context=>context.documentUrl===url)
    || contexts.find(context=>routes.has(context.documentUrl?.split(/[?#]/,1)[0]));
  if(existing){
    try{
      await chrome.tabs.update(existing.tabId,{active:true});
      await chrome.windows.update(existing.windowId,{focused:true});
      return;
    }catch{ /* The page may have closed while the toolbar button was clicked. */ }
  }
  await chrome.tabs.create({url});
}

chrome.action.onClicked.addListener(()=>void openWorkbench().catch(console.error));

async function native(op, data={}) {
  let reply;
  try { reply = await chrome.runtime.sendNativeMessage(HOST,{op,data}); }
  catch(error) { throw Error(`无法连接本地归档程序。请检查安装（${error.message}）。`); }
  if(!reply?.ok)throw Error(reply?.error||'本地程序未返回结果');
  return reply.result;
}

// Keep one idle process for the next user action. Each message opens a fresh
// database transaction. School URLs and file bodies are never cached for reuse.
function keepWarm(connection){
  if(warmHost){connection.close();return;}
  warmHost=connection;
  warmTimeout=setTimeout(releaseWarmHost,45_000);
}

function releaseWarmHost(){
  clearTimeout(warmTimeout);
  warmHost?.close();
  warmHost=undefined;
}
chrome.runtime.onSuspend?.addListener(releaseWarmHost);

function runConnection(){
  if(warmHost){
    const connection=warmHost;
    clearTimeout(warmTimeout);
    warmHost=undefined;
    return connection;
  }
  let port;
  let pending;
  function close(){
    const current=port;
    port=undefined;
    current?.disconnect();
  }
  function connect(){
    const current=chrome.runtime.connectNative(HOST);
    current.onMessage.addListener(reply=>{
      if(port!==current||!pending)return;
      const {resolve,reject}=pending;
      pending=undefined;
      if(reply?.ok)resolve(reply.result);
      else reject(Error(reply?.error||'本地程序未返回结果'));
    });
    current.onDisconnect.addListener(()=>{
      const message=chrome.runtime.lastError?.message;
      if(port!==current)return;
      port=undefined;
      pending?.reject(Error(message||'本地归档程序连接已关闭。'));
      pending=undefined;
    });
    port=current;
  }
  async function request(op,data){
    if(pending)throw Error('上一次本地操作仍在进行。');
    if(!port)connect();
    return new Promise((resolve,reject)=>{
      pending={resolve,reject};
      try{port.postMessage({op,data});}
      catch(error){pending=undefined;close();reject(error);}
    });
  }
  // Background tabs may finish together. Native Messaging uses ordered replies.
  let tail=Promise.resolve();
  function call(op,data={}){
    const result=tail.then(()=>request(op,data));
    tail=result.catch(()=>{});
    return result;
  }
  return {call,close};
}

async function readStartup(){
  const connection=runConnection();
  try{
    const local=await connection.call('host_info');
    const config=await connection.call('config');
    const schema=await connection.call('filter_schema');
    keepWarm(connection);
    return {local,config,schema};
  }catch(error){
    connection.close();
    throw error;
  }
}

function startup(){
  return startupInFlight??=readStartup().finally(()=>{startupInFlight=undefined;});
}

async function status(value) {
  await chrome.storage.local.set({status:value});
}

async function listCourses(root, term) {
  const requested=term==='current'?'':term || folderSemester(root);
  if(requested&&!semesterKey(requested))throw Error('请填写学期，例如 2025-2026夏。');
  const tab=await chrome.tabs.create({url:HOME,active:false});
  try { return await discover(tab,requested); }
  finally { await chrome.tabs.remove(tab.id).catch(()=>{}); }
}

async function fingerprint(value){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
}

const itemVersion=item=>fingerprint([item.source,item.title,item.original,item.updated,item.published,item.due,item.bytes,item.estimated_bytes,item.body_digest]);

export const cutoff=(filters,time)=>dateRange(filters,time).from;

function matchCourse(course, selection) {
  if(!selection?.length)return true;
  const aliases={'抽代':'抽象代数','数分':'数学分析','ODE':'常微分方程','马原':'马克思主义基本原理','自动机':'形式语言与自动机','物理':'大学物理'};
  return selection.some(word=>[course.name,course.id,course.code].some(x=>x?.toLowerCase().includes((aliases[word]||word).toLowerCase())));
}

async function sync(params={},taskId=null,connection=runConnection(),started=Date.now()) {
  const captured={state:'running',time:new Date(started).toISOString(),mode:params.mode||'sync',filter:params.filter||{},results:[],warnings:[],deferred:[],planned:[]};
  let token,recent;
  const tabs=[];
  let failed=false;
  const targets=params.retry||params.selected;
  const remaining=new Map((targets||[]).map(item=>[item.source,item]));
  if(targets)captured.total=targets.length;
  try {
    await status(captured);
    captured.reportId=await connection.call('report_start',{
      mode:params.mode||'sync',courses:params.courses||[],filter:params.filter||{},
      origin:taskId?'agent':params.retry?'retry':params.selected?'approval':'button'
    });
    ({token}=await connection.call('arm',{report_id:captured.reportId}));
    const cfg=await connection.call('config');
    if(!cfg.confirmed)throw Error('先选择本地目录并确认规则');
    captured.root=cfg.root;
    if(params.expectedRoot&&(cfg.root!==params.expectedRoot||cfg.semester!==params.expectedSemester)){
      throw Error('已保存的目录或学期在另一个页面被更改，请刷新同步页。');
    }
    captured.configStamp=await fingerprint(cfg);
    if(params.configStamp&&params.configStamp!==captured.configStamp)throw Error('归档规则已修改，请重新预览。');
    if(params.retryRoot&&cfg.root!==params.retryRoot)throw Error('资料目录已切换，请返回原同步目录后重试。');
    const directorySemester=folderSemester(cfg.root);
    const savedSemester=semesterKey(cfg.semester);
    if(!cfg.explicit_semester && directorySemester && savedSemester && directorySemester!==savedSemester){
      throw Error(`资料目录属于 ${directorySemester}，请重新读取目录和课程并确认规则。`);
    }
    const tab=await chrome.tabs.create({url:HOME,active:false});
    tabs.push(tab);
    const {courses,semester}=await discover(tab,savedSemester || directorySemester);
    captured.semester=semester;
    const matches=courses.filter(c=>targets?targets.some(x=>x.course_id===c.id):matchCourse(c,params.courses));
    if(!matches.length)throw Error('没有匹配的学堂课程');
    const disabled=matches.filter(course=>cfg.courses[course.id]?.enabled===false);
    if(disabled.length&&(params.courses?.length||disabled.length===matches.length)){
      captured.disabledCourses=disabled.map(course=>course.name);
      captured.warnings.push(`课程已停用，未读取资料：${captured.disabledCourses.join('、')}。要检查这门课，请在「资料目录与规则」勾选「同步这门课」。`);
    }
    const queue=matches.filter(course=>{
      if(!cfg.courses[course.id])captured.warnings.push(`${course.name} 是新增课程，请先确认它的归档规则。`);
      return cfg.courses[course.id] && cfg.courses[course.id].enabled!==false;
    });
    // Independent tabs may navigate concurrently. Wait for all active workers
    // before closing a report or releasing its archive lock, even on failure.
    let failure;
    async function work(index){
      try{
        const page=index===0?tab:await chrome.tabs.create({url:'about:blank',active:false});
        if(index!==0)tabs.push(page);
        while(queue.length && !failure)await processCourse(page,queue.shift());
      }catch(error){failure??=error;}
    }
    const limit=params.mode==='scan'?5:3;
    await Promise.all(Array.from({length:Math.min(limit,queue.length)},(_,index)=>work(index)));
    if(failure)throw failure;

    async function processCourse(page,course){
      const rule=cfg.courses[course.id];
      const filters={...cfg.defaults,...rule.filters,...params.filter};
      captured.course=targets?'正在核对 · '+course.name:course.name;
      await status(captured);
      const result=await collect(page,course,{filters,...dateRange(filters,Date.parse(captured.time)),
        targets:targets?.filter(x=>x.course_id===course.id)});
      if(failure)return;
      captured.warnings.push(...result.warnings);
      if(result.items.some(item=>item.adapter==='attachment'&&item.source.includes(':meta:'))){
        recent??=connection.call('summary').then(data=>data.recent||[]).catch(()=>[]);
        const history=await recent;
        for(const item of result.items)if(item.adapter==='attachment')reuseAttachmentSource(item,history);
      }
      if(params.selected){
        const chosen=[];
        for(const item of result.items){
          const previous=remaining.get(item.source);
          if(!previous)continue;
          remaining.delete(item.source);
          if(await itemVersion(item)===previous.version)chosen.push(item);
          else captured.warnings.push(`${item.title} 内容信息已变更，请重新预览后下载。`);
        }
        await processItems(page,chosen);
      }else if(params.retry){
        const chosen=result.items.filter(item=>remaining.delete(item.source));
        await processItems(page,chosen);
      }else await processItems(page,result.items);
    }
    for(const item of remaining.values())captured.warnings.push(`本次筛选范围内未找到该资料，请核对日期和课程设置（${item.title}）。`);
    captured.state='done';
  } catch(error) {
    failed=true;
    captured.state=error instanceof LoginRequired?'login_required':'error';
    captured.error=error.message;
  } finally {
    delete captured.course;
    if(token)await connection.call('finish',{token}).catch(e=>captured.warnings.push(e.message));
    await Promise.all(tabs.map(page=>chrome.tabs.remove(page.id).catch(()=>{})));
    if(captured.reportId) await connection.call('report_finish',{
      id:captured.reportId,state:captured.state,semester:captured.semester,
      warnings:captured.warnings,error:captured.error
    }).catch(e=>captured.warnings.push(`同步报告未能结案：${e.message}`));
    captured.elapsedMs=Date.now()-started;
    try{
      await status(captured);
      if(taskId)await connection.call('complete',{id:taskId,error:failed?captured.error:null,
        summary:{state:captured.state,report_id:captured.reportId,results:captured.results,warnings:captured.warnings,deferred:captured.deferred}}).catch(()=>{});
    }finally{
      if(!failed && !taskId)keepWarm(connection);
      else connection.close();
    }
  }
  return captured;

  async function processItems(page,items) {
    // Set a finite per-request limit for Native Messaging payloads, particularly web-only tasks.
    for(let start=0;start<items.length;start+=30){
      const batch=items.slice(start,start+30);
      const plan=await connection.call('plan',{token,items:batch,filter:params.filter,approved:params.approved,preview:params.mode==='scan'});
      // Attachment URLs are independent. Course-file buttons share a tab,
      // so those operations must remain sequential.
      for(let i=0;i<batch.length;){
        const pair=targets&&batch[i].adapter==='attachment'&&batch[i+1]?.adapter==='attachment';
        if(pair){
          const settled=await Promise.allSettled([applyDecision(batch[i],plan[i]),applyDecision(batch[i+1],plan[i+1])]);
          const error=settled.find(x=>x.status==='rejected');
          if(error)throw error.reason;
          i+=2;
        }else{
          await applyDecision(batch[i],plan[i]);
          i++;
        }
      }
      async function applyDecision(item,decision){
        if(!params.retry&&['excluded','outside_range'].includes(decision.status))return;
        const downloadable=['download','verify_candidate'].includes(decision.status);
        if(/_ask$/.test(decision.status)||params.mode==='scan'&&downloadable){
          const choice={...publicItem(item),course_id:item.course_id,sectionId:item.sectionId,reason:decision.status,target:decision.target_preview||decision.path,version:await itemVersion(item)};
          (downloadable?captured.planned:captured.deferred).push(choice);
        }
        if(!downloadable||params.mode==='scan'){
          captured.results.push({...publicItem(item),...decision});
          return;
        }
        let stage='download';
        try {
          if(targets){
            captured.course=(item.adapter==='body'?'正在归档':'正在下载')+' · '+(item.original||item.title);
            await status(captured);
          }
          const path=item.adapter==='body'?null:await download(page,item);
          stage='archive';
          const final=await connection.call('archive',{token,item,path,filter:params.filter,approved:params.approved});
          captured.results.push({...publicItem(item),...final});
        } catch(error) {
          await connection.call('report_failure',{token,source:item.source,error:error.message,stage}).catch(e=>captured.warnings.push(`记录下载异常失败：${e.message}`));
          if(error instanceof LoginRequired)throw error;
          captured.results.push({...publicItem(item),status:'download_error',error:error.message});
        }
        await status(captured);
      }
    }
  }
}

function publicItem(item){
  return {source:item.source,title:item.title,course:item.course_name,kind:item.kind,
          bytes:item.bytes||item.estimated_bytes,published:item.published,publisher:item.publisher,
          date_label:item.date_label,due:item.due,
          original:item.original,reason:item.reason};
}

async function reportWithEvidence(data){
  const result=await native('report_get',data);
  const failed=result.items.filter(item=>item.status==='download_error'&&item.source.includes(':file:')&&item.planned_at&&item.recorded_at);
  await Promise.all(failed.slice(0,20).map(async item=>{
    const key=item.source.split(':file:')[1];
    try{
      const rows=await chrome.downloads.search({query:[key],startedAfter:item.planned_at,startedBefore:item.recorded_at,limit:15});
      const match=rows.find(entry=>matchesCourseDownload(entry,key));
      item.browser_evidence=match?`Chrome 找到同课件编号的记录（${match.state==='complete'?'已完成':match.state==='interrupted'?'已中断':'未完成'}${match.error?`，${match.error}`:''}）。`:
        '从列入下载计划到报错，Chrome 没有同课件编号的下载记录。';
    }catch{ /* Historical browser records may no longer be accessible. */ }
  }));
  return result;
}

async function handle(op,data){
  if(op==='wake')return true;
  if(op==='startup')return startup();
  if(op==='courses')return listCourses(data.root,data.term);
  if(op==='report_get')return reportWithEvidence(data);
  if(['config','filter_defaults','filter_schema','infer','config_save','summary','pick_folder','report_list','report_review','host_info','pending_summary','manual_classify'].includes(op))return native(op,data);
  if(op==='status')return (await chrome.storage.local.get('status')).status||{state:'idle'};
  if(op==='run'){
    if(active)throw Error('已有同步任务正在运行');
    active=true;
    try{
      void sync(data).catch(error=>status({state:'error',error:error.message})).finally(()=>{active=false;});
    }catch(error){active=false;throw error;}
    return {state:'running'};
  }
  if(op==='approve'){
    const started=Date.now();
    if(active)throw Error('请先等待当前任务完成');
    const previous=(await chrome.storage.local.get('status')).status;
    if(active)throw Error('请先等待当前任务完成');
    if(previous?.state!=='done'||data.id!==previous.reportId)throw Error('配置或同步报告已变更，请重新预览。');
    const connection=runConnection();
    active=true;
    try{
      if(await fingerprint(await connection.call('config'))!==previous.configStamp){
        throw Error('配置或同步报告已变更，请重新预览。');
      }
      if(!Array.isArray(data.sources)||!data.sources.length)throw Error('请选择要下载的资料');
      const selected=[...previous.planned,...previous.deferred].filter(x=>data.sources.includes(x.source));
      if(selected.length!==data.sources.length)throw Error('请选择当前报告中的待下载资料');
      void sync({courses:[...new Set(selected.map(x=>x.course_id))],selected,
        approved:selected.filter(x=>x.reason.endsWith('_ask')).map(x=>x.source),
        configStamp:previous.configStamp,filter:previous.filter},null,connection,started).finally(()=>{active=false;});
    }catch(error){connection.close();active=false;throw error;}
    return {state:'running'};
  }
  if(op==='retry'){
    if(active)throw Error('请先等待当前任务完成');
    active=true;
    try{
      const context=await native('report_retry_context',data);
      const courses=[...new Set(context.items.map(item=>item.course_id))];
      void sync({courses,retry:context.items,retryRoot:context.root,filter:context.filter})
        .finally(()=>{active=false;});
    }catch(error){active=false;throw error;}
    return {state:'running'};
  }
  throw Error('未知操作');
}

chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if(sender.id!==chrome.runtime.id)return;
  if(sender.tab && msg.op!=='wake'){
    const page=sender.url?.split(/[?#]/,1)[0];
    const allowed=page===chrome.runtime.getURL('panel.html')?WORKBENCH_ACTIONS:
      page===chrome.runtime.getURL('report.html')?REPORT_ACTIONS:[];
    if(!allowed.includes(msg.op))return;
  }
  void handle(msg.op,msg.data||{}).then(result=>reply({result})).catch(error=>reply({error:error.message}));
  return true;
});

async function ensureAlarm(){
  if(!await chrome.alarms.get(ALARM))await chrome.alarms.create(ALARM,{periodInMinutes:0.5});
}

chrome.runtime.onInstalled.addListener(()=>void ensureAlarm());
chrome.runtime.onStartup.addListener(()=>void ensureAlarm());
void ensureAlarm();
chrome.alarms.onAlarm.addListener(alarm=>{
  if(alarm.name!==ALARM||active)return;
  active=true;
  void (async()=>{
    const request=await native('claim');
    if(request)await sync(request.params,request.id);
  })().catch(()=>{}).finally(()=>{active=false;});
});
