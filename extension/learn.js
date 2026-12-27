// Only rendered school pages and their normal download controls are used.
import {withinRange} from './date-range.js';

export const HOME = 'https://learn.tsinghua.edu.cn/f/wlxt/index/course/student/';
const ORIGIN = new URL(HOME).origin;
export class LoginRequired extends Error {}

export function schoolUrl(value) {
  const url = new URL(value, HOME);
  if (url.origin !== ORIGIN || !/^\/[fb]\/wlxt\//.test(url.pathname)) throw Error('链接超出网络学堂范围');
  return url.href;
}

export function published(value) {
  return value?.match(/\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?/)?.[0] ?? null;
}

export function classify(title, section, ext) {
  if (ext === '.mp4' || /录像|录屏|回放/.test(title)) return '录像';
  if (/答案|解答|讲评/.test(title)) return '答案';
  if (/作业|选做题|附加题/.test(title)) return '题目';
  if (ext === '.zip' && /^(?:hw[ _-]*x?|homework|assignment|job|lab)[ _-]*\d+|^project(?:[ _-]|\d|$)/i.test(title)) return '题目';
  if (/预习|课堂笔记/.test(`${title} ${section}`)) return '课件';
  if (/讲义|教材/.test(title)) return '讲义';
  if (section === '公告附件') return '公告附件';
  if (/教案|课件/.test(section) || /第.+[讲次课]|lecture|ppt/i.test(title)) return '课件';
  return '其他';
}

const nap = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(read, validate, timeout = 10000, interval = 200) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await read();
    if (validate(last)) return last;
    await nap(interval);
  }
  throw Error('等待页面资料加载超时');
}

export async function openPage(tab, url, forceReload = false) {
  const target = schoolUrl(url);
  const before = await chrome.tabs.get(tab.id);
  if (forceReload || (before.pendingUrl || before.url) !== target) {
    await chrome.tabs.update(tab.id, {url: target});
  }
  const current = await waitFor(() => chrome.tabs.get(tab.id), t => t.status === 'complete' && !t.pendingUrl,10000,35);
  if (!current.url?.startsWith(ORIGIN + '/f/wlxt/')) {
    throw new LoginRequired('网络学堂登录已失效，请在 Chrome 中登录后重试。');
  }
  tab.url = current.url;
  return current;
}

async function evaluate(tab, fn, ...args) {
  const current = await chrome.tabs.get(tab.id);
  if (!current.url?.startsWith(ORIGIN + '/f/wlxt/')) {
    if (current.url?.startsWith('chrome-error:')) throw Error('浏览器拦截了此下载');
    throw new LoginRequired('学堂会话已离开已登录页面。');
  }
  const [result] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:fn,args});
  if (result?.error) throw Error('网页操作失败');
  return result.result;
}

export function semesterKey(value = '') {
  return value.normalize('NFKC').trim().match(/^(\d{4}-\d{4}[秋春夏])(?:季)?(?:学期)?(?:课程)?$/)?.[1] || '';
}

export function folderSemester(root = '') {
  return semesterKey(root.split(/[\\/]+/).filter(Boolean).at(-1));
}

async function cardCourses(tab, container) {
  return waitFor(() => evaluate(tab, selector => {
    const region = document.querySelector(selector);
    if (!region) return [];
    const links = [...region.querySelectorAll('a[href]')].filter(a => a.getClientRects().length && a.href.includes('wlkcid='));
    return links.filter(a => a.pathname.endsWith('/course')).map(a => {
      const id = new URL(a.href).searchParams.get('wlkcid');
      const label = a.innerText.trim().normalize('NFKC');
      const code = label.match(/\(([^()]*)\)$/)?.[1] || id;
      const names = Object.fromEntries(links.filter(l=>new URL(l.href).searchParams.get('wlkcid')===id && /^(课件|作业|公告)/.test(l.innerText.trim())).map(l=>[l.innerText.trim().slice(0,2),l.href]));
      return {id,code,name:label.replace(/\([^()]*\)$/,'').trim(),links:names};
    });
  },container), courses => courses.length);
}

async function historicalCourses(tab, semester) {
  await evaluate(tab, () => document.querySelector('#profile2-tab').click());
  const read = () => evaluate(tab, () => {
    const table = document.querySelector('#over #overtable');
    if (!table?.getClientRects().length) return null;
    const rows = [...table.querySelectorAll('tbody tr')].flatMap(row => {
      const link = row.cells[1]?.querySelector('a[href*="wlkcid="]');
      return link ? [{name:link.innerText.trim(),homepage:link.href,semester:row.cells[3]?.innerText.trim() || '',role:row.cells[2]?.innerText.trim()}] : [];
    });
    const next = document.querySelector('#over #overtable_next');
    return {rows,empty:Boolean(table.querySelector('.dataTables_empty')),next:Boolean(next && !next.classList.contains('disabled'))};
  });
  const ready = page => page && (page.rows.length || page.empty);
  const key = page => page.rows.map(row => row.homepage).join('|');
  const courses = new Map();
  const seen = new Set();
  let page = await waitFor(read, ready);
  while (true) {
    const signature = key(page);
    if (seen.has(signature)) throw Error('学堂历史课程分页重复，请重试。');
    seen.add(signature);
    for (const row of page.rows) {
      if (semesterKey(row.semester)!==semester || row.role!=='所学课程') continue;
      const homepage = schoolUrl(row.homepage);
      const id = new URL(homepage).searchParams.get('wlkcid');
      if (id) courses.set(id,{id,code:id,name:row.name,homepage,links:{}});
    }
    if (!page.next) break;
    await evaluate(tab, () => document.querySelector('#over #overtable_next').click());
    page = await waitFor(read, value => ready(value) && key(value)!==signature);
  }
  if (!courses.size) throw Error(`学堂没有找到 ${semester} 的已选课程，请核对资料目录对应的学期。`);
  return [...courses.values()];
}

export async function discover(tab, requested = '') {
  await openPage(tab,HOME);
  try {
    const terms = await waitFor(() => evaluate(tab, () => ({
      current:document.querySelector('#profile0-tab')?.innerText.trim() || '',
      next:document.querySelector('#profile-tab')?.innerText.trim() || ''
    })), value => value.current);
    const semester = semesterKey(requested) || semesterKey(terms.current) || terms.current;
    let courses;
    if (!requested || semester===semesterKey(terms.current)) {
      courses = await cardCourses(tab,'#course1');
    } else if (semester===semesterKey(terms.next)) {
      await evaluate(tab, () => document.querySelector('#profile-tab').click());
      try { courses = await cardCourses(tab,'#course2'); }
      catch (error) {
        if (error instanceof LoginRequired) throw error;
        throw Error(`学堂还没有显示 ${semester} 的已选课程。`);
      }
    } else {
      courses = await historicalCourses(tab,semester);
    }
    return {semester,courses:courses.map(course => ({...course,semester}))};
  } catch(error) {
    if (error instanceof LoginRequired) throw error;
    const login = await evaluate(tab, () => !document.body.innerText.includes('退出登录') && /登录|统一身份/.test(document.body.innerText));
    if (login) throw new LoginRequired('请先登录网络学堂。');
    throw error;
  }
}

const fileRows = async tab => evaluate(tab, () => ({
  empty:/暂无课件|没有您要搜索的内容/.test(document.body.innerText),
  section:[...document.querySelectorAll('li[kjflid]')].filter(e=>e.getClientRects().length).map(e=>[e.getAttribute('kjflid'),e.innerText.trim(),e.classList.contains('active')]),
  rows:[...document.querySelectorAll('li[wjid]')].map(e=>({id:e.getAttribute('wjid'),title:e.querySelector('.spancolor')?.innerText.trim()||e.getAttribute('kjbt'),published:e.querySelector('.timess')?.innerText.trim(),bytes:Number(e.getAttribute('filesize'))||null, ext:e.querySelector('.fileType')?.innerText.trim(),download:[...e.querySelectorAll('a.btn')].some(a=>a.textContent.trim()==='下载')}))
}));

async function getFileSection(tab, section, last = '') {
  if (section && !section[2]) {
    await evaluate(tab,id => {
      const control=[...document.querySelectorAll('li[kjflid]')].find(e=>e.getAttribute('kjflid')===id && e.getClientRects().length);
      if (!control) throw Error('未找到文件分类');
      control.click();
    },section[0]);
  }
  return waitFor(() => fileRows(tab), r => r.empty || (r.rows.length && r.rows.map(x=>x.id).join('|')!==last));
}

function schoolItem(course,row,section,sectionId) {
  const ext=row.ext ? '.'+row.ext.replace(/^\./,'').toLowerCase(): '';
  return {course_id:course.id,course_name:course.name,source:course.id+':file:'+row.id,
          title:row.title,published:published(row.published),bytes:row.bytes,ext,
          kind:classify(row.title,section,ext),section,sectionId,location:course.links['课件'],
          origin_id:row.id,adapter:'file'};
}

async function courseFiles(tab,course,scope) {
  const targets=scope.targets?.filter(x=>x.source.startsWith(course.id+':file:'));
  if (!course.links['课件'] || targets?.length===0) return [];
  await openPage(tab,course.links['课件']);
  const first=await waitFor(() => fileRows(tab), r => r.empty || r.rows.length || r.section.length);
  const result=[];
  let last='';
  const sections=first.section.length?first.section:[[null,'课件',true]];
  const missing=targets && new Set(targets.map(x=>x.source));
  if(targets){
    const preferred=new Set(targets.map(x=>x.sectionId));
    sections.sort((a,b)=>Number(preferred.has(b[0]))-Number(preferred.has(a[0])));
  }
  let firstSection=true;
  for (const section of sections) {
    if (scope.filters?.exclude_exercises !== false && /习题课/.test(section[1])) continue;
    const [id,name,active]=section;
    const current=await getFileSection(tab,[id,name,firstSection&&active],last);
    firstSection=false;
    last=current.rows.map(x=>x.id).join('|');
    for(const row of current.rows){
      if(!row.download || !row.title)continue;
      const item=schoolItem(course,row,section[1],section[0]);
      if(missing && !missing.delete(item.source))continue;
      if(withinRange(item,scope))result.push(item);
    }
    if(missing?.size===0)break;
  }
  return result;
}

async function rowsInTable(tab,label=null) {
  if(label) await evaluate(tab, text=>{
    const e=[...document.querySelectorAll('ul.mytabs li')].find(x=>x.getClientRects().length&&x.innerText.trim()===text);
    if (e && !e.classList.contains('active')) e.click();
  },label);
  const visibleTable = () => evaluate(tab, () => {
    const ready=[...document.querySelectorAll('.dataTables_info')].some(x=>x.getClientRects().length&&/共\s*\d+\s*条|暂无|没有/.test(x.innerText));
    const entries=[...document.querySelectorAll('tr')].filter(x=>x.getClientRects().length&&x.querySelectorAll('td').length>=3).map(row=>{
      const table=row.closest('table');
      const headers=[...table.querySelectorAll('thead th')].map(e=>e.innerText.trim());
      return {headers,cols:[...row.querySelectorAll('td')].map(e=>e.innerText.trim()),
              url:[...row.querySelectorAll('a[href]')].find(a=>a.href.startsWith(location.origin+'/f/wlxt/')&&a.innerText.trim().length>1)?.href};
    }).filter(r=>r.url);
    const info=[...document.querySelectorAll('.dataTables_info')].find(x=>x.getClientRects().length);
    return {ready,entries,total:Number(info?.innerText.match(/共\s*(\d+)/)?.[1]||0)};
  });
  let current=await waitFor(visibleTable,r=>r.ready||r.entries.length);
  if(current.total>current.entries.length){
    const changed=await evaluate(tab,()=>{
      const select=[...document.querySelectorAll('.dataTables_length select')].find(e=>e.getClientRects().length&&[...e.options].some(o=>o.value==='-1'||o.textContent.trim()==='All'));
      if(!select)return false;
      const all=[...select.options].find(o=>o.value==='-1'||o.textContent.trim()==='All');
      if(select.value===all.value)return false;
      select.value=all.value;
      select.dispatchEvent(new Event('change',{bubbles:true}));
      return true;
    });
    if(changed){
      try{current=await waitFor(visibleTable,r=>r.ready&&r.entries.length>=r.total,6000);}
      catch{current=await visibleTable();}
    }
  }
  return current;
}

async function largeList(tab) {
  // It is safe to expose truncation as a warning rather than dropping records silently.
  return evaluate(tab,()=>[...document.querySelectorAll('.dataTables_info')].some(e=>e.getClientRects().length&&Number(e.innerText.match(/共\s*(\d+)/)?.[1]||0)>[...document.querySelectorAll('tr')].filter(x=>x.getClientRects().length&&x.querySelectorAll('td').length>=3).length));
}

async function attached(tab, type) {
  return evaluate(tab,type=>{
    const labels=type==='notice'?['公告附件']:['作业说明','作业附件','答案说明','答案附件',
      '生效日期','生效时间','发布日期','发布时间','截止日期','截止日期(GMT+8)','截止时间',
      '答案发布日期','答案发布时间','答案公开时间'];
    const normalize=text=>text.normalize('NFKC').replace(/[\s:：]+$/g,'').replace(/\s+/g,'');
    const result={};
    const nodes=[...document.querySelectorAll('label,span,p,div,dt,th')].filter(e=>e.getClientRects().length);
    for(const key of labels){
      const el=nodes.find(e=>e.childElementCount===0&&normalize(e.textContent.trim())===key)
        || nodes.find(e=>normalize(e.innerText.trim())===key);
      if(!el)continue;
      const holder=el.parentElement;
      const links=[...holder.querySelectorAll('a[href]')];
      const text=holder.innerText.split('\n').slice(1).join('\n').trim();
      const value=/日期|时间/.test(key)?el.nextElementSibling?.innerText?.trim()||text:text;
      result[key]={text:value, files:links.filter(a=>a.innerText.trim()==='下载').map((a,i)=>{
        const caption=links.filter(x=>x.innerText.trim()&&x.innerText.trim()!=='下载')[i]?.innerText.trim();
        const label=a.parentElement?.parentElement?.innerText.match(/([\d.]+)\s*([KMG])(?:B)?\b/i);
        const estimated=label?Math.ceil(Number(label[1])*1024**('KMG'.indexOf(label[2].toUpperCase())+1)):null;
        return {name:caption,href:a.href,estimated,number:i};
      })};
    }
    return result;
  },type);
}

function detailDate(details,keys){
  for(const key of keys){
    const date=published(details[key]?.text);
    if(date)return date;
  }
  return null;
}

function entryDate(row,key) {
  // “答案发布时间” must never supply the release date of the question.
  const index=row.headers.findIndex(x=>x.includes(key) && x.includes('答案')===key.includes('答案'));
  return index>=0?published(row.cols[index]):null;
}

function entryCol(row,key,fallback) {
  const index=row.headers.findIndex(x=>x.includes(key));
  return row.cols[index>=0?index:fallback];
}

export function assignmentDates(row,data){
  const effective=entryDate(row,'生效日期') || entryDate(row,'生效时间') || detailDate(data,['生效日期','生效时间']);
  return {
    release:effective || entryDate(row,'发布时间') || entryDate(row,'发布日期') || detailDate(data,['发布日期','发布时间']),
    label:effective?'生效日期':'发布时间',
    answer:entryDate(row,'答案发布时间') || entryDate(row,'答案发布日期') || entryDate(row,'答案公开时间')
      || detailDate(data,['答案发布日期','答案发布时间','答案公开时间']),
    due:entryDate(row,'截止日期') || entryDate(row,'截止时间') || detailDate(data,['截止日期(GMT+8)','截止日期','截止时间'])
  };
}

function wants(kinds,kind){
  if(!kinds || kinds.includes(kind))return true;
  if(kind==='题目')return kinds.includes('普通题目')||kinds.includes('选做题');
  if(kind==='答案')return kinds.includes('普通答案')||kinds.includes('选做题答案');
  return false;
}

export function needsAssignmentDetail(row,scope){
  const kinds=scope.filters?.kinds;
  const {release,due,answer}=assignmentDates(row,{});
  // An old question may have a new answer visible only on its detail page.
  return (wants(kinds,'题目') && withinRange({kind:'题目',published:release,due},scope))
    || (wants(kinds,'答案') && withinRange({kind:'答案',published:answer},scope));
}

async function digestText(body) {
  const sha=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body));
  return Array.from(new Uint8Array(sha), b=>b.toString(16).padStart(2,'0')).join('');
}

// This particular route already identifies the file in two path components.
// Other routes (e.g. /download?wjid=...) require the query to distinguish files.
const homeworkPath=/^\/b\/wlxt\/kczy\/zy\/student\/downloadFile\/[\w-]{20}\/[\w-]{60,80}$/;

export async function attachmentIdentity(href,file) {
  const {pathname,searchParams}=new URL(schoolUrl(href));
  for(const key of [...searchParams.keys()]){
    if(/^(?:_+|_?t|timestamp|cachebuster|token|access_token|session(?:_?id)?|signature|expires)$/i.test(key))searchParams.delete(key);
  }
  if(file && homeworkPath.test(pathname) &&
     ![...searchParams.keys()].some(k=>/id$|^v$|^ver|revision|file|path|name|index|number|hash|digest|size/i.test(k))){
    return pathname+':meta:'+await digestText(JSON.stringify([file.name,file.estimated]));
  }
  if(!searchParams.size)return pathname;
  searchParams.sort();
  return `${pathname}:${await digestText(searchParams.toString())}`;
}

// Reuse an existing ledger entry only for the same course, task, file path and
// metadata. The native host still verifies the actual local file's digest.
export function reuseAttachmentSource(item,history) {
  const marker=item.source.lastIndexOf(':meta:');
  if(marker<0)return;
  const prefix=item.source.slice(0,marker);
  const candidates=history.filter(entry=>entry.source===prefix ||
    (entry.source.startsWith(prefix+':') && /^[a-f0-9]{64}$/.test(entry.source.slice(prefix.length+1))));
  if(!candidates.length || new Set(candidates.map(row=>row.relative)).size!==1 ||
     history.some(row=>row.source===item.source))return;
  const row=candidates[0];
  const old=row.item;
  if(!old || ['course_id','kind','title','published','updated','ext','estimated_bytes'].some(k=>(item[k]??null)!==(old[k]??null)))return;
  const name=s=>s?.replace(/(?: \(\d+\))+(?=\.[^.]+$)/,'');
  if(name(old.original)===name(item.original))item.source=row.source;
}

function detailId(row,notice){
  const url=new URL(row.url);
  return url.searchParams.get(notice?'id':'zyid') || url.pathname+':'+entryCol(row,notice?'公告标题':'作业题目',notice?0:1);
}

// Use IDs from the preview. Resolve URLs on the live site, never from a stored download link.
function detailTargets(course,scope,notice){
  const kinds=notice?['公告附件']:['题目','答案'];
  return scope.targets?.filter(x=>kinds.some(kind=>x.source.startsWith(course.id+':'+kind+':')));
}

function targetRows(rows,course,targets,notice){
  if(!targets)return rows;
  const kinds=notice?['公告附件']:['题目','答案'];
  return rows.filter(row=>kinds.some(kind=>{
    const prefix=course.id+':'+kind+':'+detailId(row,notice)+':';
    return targets.some(x=>x.source.startsWith(prefix));
  }));
}

async function details(tab,row,course,type,scope) {
  const url=schoolUrl(row.url);
  await openPage(tab,url);
  const data=await attached(tab,type);
  const notice=type==='notice';
  const title=entryCol(row,notice?'公告标题':'作业题目',notice?0:1);
  const dates=notice?{release:entryDate(row,'发布时间'),label:'发布时间',due:null}:assignmentDates(row,data);
  const publisher=notice?entryCol(row,'发布者',1):null;
  const id=detailId(row,notice);
  const res=[];
  const keys=notice?[['公告附件','公告附件',null]]:[['作业附件','题目','作业说明'],['答案附件','答案','答案说明']];
  for(const [section,kind,description] of keys){
    const files=data[section]?.files||[];
    const date=kind==='答案'?dates.answer:dates.release;
    const date_label=kind==='答案'?'答案发布时间':dates.label;
    const metadata={course_id:course.id,course_name:course.name,title,section,kind,published:date,date_label,publisher,due:dates.due,
                    location:url,report_location:notice?url:course.links['作业']};
    if(!wants(scope.filters?.kinds,kind) || !withinRange(metadata,scope))continue;
    for(const file of files){
      const href=schoolUrl(file.href);
      if(!new URL(href).pathname.includes('/download'))continue;
      const uniquePath=files.length===1 || !files.some(other=>other!==file &&
        new URL(other.href,HOME).pathname===new URL(href).pathname);
      const origin=await attachmentIdentity(href,uniquePath?file:null);
      const name=file.name||title;
      const ext=name.match(/\.[A-Za-z0-9]+$/)?.[0].toLowerCase()||'';
      res.push({...metadata,title:kind==='答案'&&!notice?title+'-答案':title,original:name,source:`${course.id}:${kind}:${id}:${origin}`,
                ext,bytes:null,estimated_bytes:file.estimated,href,adapter:'attachment'});
    }
    const body=description && data[description]?.text;
    if (body && !files.length) {
      res.push({...metadata,source:`${course.id}:${kind}:${id}:body`,ext:'.md',bytes:null,body,body_digest:await digestText(body),adapter:'body'});
    }
  }
  return res;
}

async function courseAssignments(tab,course,scope,warnings) {
  const kinds=scope.filters?.kinds;
  const targets=detailTargets(course,scope,false);
  if(!course.links['作业'] || targets?.length===0 || (!wants(kinds,'题目')&&!wants(kinds,'答案')))return [];
  await openPage(tab,course.links['作业']);
  const meta=[];
  for(const name of ['未提交','已提交未批改','已批改']) {
    try {
      const rows=await rowsInTable(tab,name);
      if (await largeList(tab))warnings.push(`${course.name}的${name}作业列表有分页，请查看学堂补充核对。`);
      meta.push(...targetRows(rows.entries,course,targets,false).filter(row=>!/^期中成绩|^期末成绩|考试成绩/.test(entryCol(row,'作业题目',1))));
      if(targets?.every(target=>targetRows(meta,course,[target],false).length))break;
    } catch(error){
      if(error instanceof LoginRequired)throw error;
      warnings.push(`${course.name} ${name}：${error.message}`);
    }
  }
  const seen=new Set();
  const results=[];
  for(const row of meta){
    const key=new URL(row.url).searchParams.get('zyid')||row.url;
    if(seen.has(key))continue;
    if(!needsAssignmentDetail(row,scope))continue;
    seen.add(key);
    try{results.push(...await details(tab,row,course,'homework',scope));}
    catch(error){if(error instanceof LoginRequired)throw error;warnings.push(`${course.name} ${entryCol(row,'作业题目',1)}：${error.message}`);}
  }
  return results;
}

async function courseNotices(tab,course,scope,warnings) {
  const targets=detailTargets(course,scope,true);
  if(!course.links['公告'] || targets?.length===0 || !wants(scope.filters?.kinds,'公告附件'))return [];
  await openPage(tab,course.links['公告']);
  const meta=[];
  for(const name of ['未过期','已过期']){
    try {
      const rows=await rowsInTable(tab,name);
      if(await largeList(tab))warnings.push(`${course.name}的${name}公告列表有分页。`);
      meta.push(...targetRows(rows.entries,course,targets,true));
      if(targets?.every(target=>targetRows(meta,course,[target],true).length))break;
    } catch(error){if(error instanceof LoginRequired)throw error;warnings.push(`${course.name} ${name}公告：${error.message}`);}
  }
  const results=[];
  const seen=new Set();
  for(const row of meta){
    if(seen.has(row.url))continue;
    seen.add(row.url);
    if(!withinRange({published:entryDate(row,'发布时间')},scope)||/成绩/.test(entryCol(row,'公告标题',0)))continue;
    try{results.push(...await details(tab,row,course,'notice',scope));}
    catch(error){if(error instanceof LoginRequired)throw error;warnings.push(`${course.name} ${entryCol(row,'公告标题',0)}：${error.message}`);}
  }
  return results;
}

export async function collect(tab,course,scope) {
  const warnings=[];
  const items=[];
  if (course.homepage) {
    await openPage(tab,course.homepage);
    try {
      const links = await waitFor(() => evaluate(tab, () => Object.fromEntries([
        ['课件','wlxt_kj_wlkc_kjxxb'],['作业','wlxt_kczy_zy'],['公告','wlxt_kcgg_wlkc_ggb']
      ].map(([name,id]) => [name,document.getElementById(id)?.href]).filter(([,href])=>href))), value => Object.keys(value).length);
      course = {...course,links};
    } catch (error) {
      if(error instanceof LoginRequired)throw error;
      return {items,warnings:[`${course.name}：${error.message}`]};
    }
  }
  for(const [name,action] of [['课件',courseFiles],['作业',courseAssignments],['公告',courseNotices]]){
    try{items.push(...await action(tab,course,scope,warnings));}
    catch(error){if(error instanceof LoginRequired)throw error;warnings.push(`${course.name} ${name}：${error.message}`);}
  }
  return {items:[...new Map(items.map(x=>[x.source,x])).values()],warnings};
}

async function downloadFinished(id,timeout=110000) {
  const end=Date.now()+timeout;
  while(Date.now()<end){
    const [entry]=await chrome.downloads.search({id});
    if(entry?.state==='complete'&&entry.exists&&entry.filename)return entry.filename;
    if(entry?.state==='interrupted')throw Error(`Chrome 下载中断：${entry.error||'未知原因'}`);
    await nap(end-Date.now()>timeout-2500?80:400);
  }
  throw Error('下载未在规定时间内完成，请稍后重试');
}

export function matchesCourseDownload(entry,fileId){
  return [entry.url,entry.finalUrl].some(raw=>{
    try{
      const url=new URL(raw);
      return url.origin===ORIGIN && url.pathname==='/b/wlxt/kj/wlkc_kjxxb/student/downloadFile'
        && url.searchParams.get('wjid')===fileId;
    }catch{return false;}
  });
}

async function triggerCourseDownload(tab,fileId,attempt){
  const [result]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',args:[fileId,attempt],func:(id,trace)=>{
    const row=[...document.querySelectorAll('li[wjid]')].find(e=>e.getAttribute('wjid')===id);
    const button=row&&[...row.querySelectorAll('a.btn')].find(a=>a.textContent.trim()==='下载');
    if(!button)return false;
    const write=(phase,status=0)=>document.documentElement?.setAttribute('data-wld-download',`${trace}:${phase}:${status}`);
    const jq=globalThis.jQuery;
    if(typeof jq==='function'){
      const target=jq(document);
      const event=`ajaxComplete.wld${trace.replaceAll('-','')}`;
      write('waiting');
      target.on(event,(_event,response,options)=>{
        const url=new URL(options.url,location.href);
        const requested=url.searchParams.get('wjid')||new URLSearchParams(options.data).get('wjid');
        if(url.pathname!=='/b/wlxt/kj/wlkc_kjxxb/student/downloadFileBefore'||requested!==id)return;
        const status=response.status;
        const allowed=response.responseJSON?.result==='success';
        write(allowed?'accepted':status>=200&&status<300?'rejected':'network',status);
        target.off(event);
      });
      setTimeout(()=>target.off(event),32_000);
    }else write('unobserved');
    button.click();
    return true;
  }});
  if(!result?.result)throw Error('课件下载按钮不存在，请刷新学堂课程文件。');
}

async function waitForCourseDownload(tab,fileId,attempt,startedAt){
  const end=Date.now()+30_000;
  let phase='unobserved';
  const after=new Date(startedAt).toISOString();
  while(Date.now()<end){
    const rows=await chrome.downloads.search({query:[fileId],startedAfter:after,orderBy:['-startTime'],limit:10});
    const entry=rows.find(row=>matchesCourseDownload(row,fileId));
    if(entry)return downloadFinished(entry.id);
    const value=await evaluate(tab,()=>document.documentElement?.getAttribute('data-wld-download'));
    const [id,observed,http]=value?.split(':')||[];
    if(id===attempt){
      phase=observed;
      if(phase==='rejected')throw Error('学堂的下载前置检查未通过，浏览器尚未接到文件。');
      if(phase==='network')throw Error(`学堂的下载前置请求失败${Number(http)>0?`（HTTP ${http}）`:''}。`);
    }
    await nap(Date.now()-startedAt<2500?80:450);
  }
  if(phase==='waiting')throw Error('等待学堂的下载前置检查超时。');
  if(phase==='accepted')throw Error('学堂已通过前置检查，Chrome 未出现与该课件编号对应的下载任务。');
  throw Error('Chrome 未出现与该课件编号对应的下载任务，未取得学堂前置检查结果。');
}

async function ensureCourseFileButton(tab, item) {
  for (let pass = 0; pass < 2; pass++) {
    await openPage(tab, item.location, pass > 0);
    let current = await waitFor(() => fileRows(tab), r => r.empty || r.rows.length || r.section.length);
    const section = item.sectionId ? current.section.find(s => s[0] === item.sectionId) : null;
    if (section && !section[2]) {
      current = await getFileSection(tab, section, current.rows.map(f => f.id).join('|'));
    }
    if (current.rows.some(f => f.id === item.origin_id && f.download)) return;
    try {
      await waitFor(() => fileRows(tab), r => r.rows.some(f => f.id === item.origin_id && f.download), 10000);
      return;
    } catch {
      if (pass > 0) return;
    }
  }
}

export async function download(tab,item) {
  if(item.adapter==='attachment') {
    const url=schoolUrl(item.href);
    if(!new URL(url).pathname.includes('/download'))throw Error('附件没有可验证的下载入口');
    const id=await chrome.downloads.download({url,conflictAction:'uniquify',saveAs:false});
    return downloadFinished(id);
  }
  await ensureCourseFileButton(tab, item);
  const attempt=crypto.randomUUID();
  const startedAt=Date.now();
  await triggerCourseDownload(tab,item.origin_id,attempt);
  return waitForCourseDownload(tab,item.origin_id,attempt,startedAt);
}
