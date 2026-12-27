import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

class Element {
  children=[];
  listeners={};
  dataset={};
  textContent='';
  hidden=false;
  checked=false;
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  addEventListener(event,listener){this.listeners[event]=listener;}
  get text(){return [this.textContent,...this.children.map(child=>child.text)].join(' ');}
}

test('report page displays changes and source, and can be marked checked',async()=>{
  const html=readFileSync(new URL('../extension/report.html',import.meta.url),'utf8');
  const fields=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([,id])=>[id,new Element()]));
  globalThis.document={getElementById:id=>fields[id],createElement:()=>new Element(),documentElement:new Element()};
  globalThis.location={search:'?id=first'};
  const requests=[];
  const report={id:'first',started_at:'2026-12-06T09:00:00+08:00',finished_at:'2026-12-06T09:01:00+08:00',
    state:'done',semester:'2026-2027秋',root:'C:/资料',options:{mode:'sync',origin:'button',courses:['抽象代数'],filter:{period:'7'}}};
  const item={status:'archived',change:'new_version',title:'第十二周作业',course:'抽象代数',kind:'题目',
    path:'抽象代数/作业/questions/第12周作业（新版）-题目.pdf',previous_path:'抽象代数/作业/questions/第12周作业-题目.pdf',
    published:'2026-12-01 21:12',date_label:'生效日期',due:'2026-12-20 23:59',url:'https://learn.tsinghua.edu.cn/f/wlxt/zy/attach'};
  const failed={status:'download_error',source:'failed-file',title:'环论总复习-参考材料',course:'抽象代数',
    kind:'课件',error:'学堂的下载前置检查未通过',browser_evidence:'Chrome 没有同课件编号的下载记录'};
  const preferences={appearance:{theme:'dark',font:'large'}};
  globalThis.chrome={storage:{local:{get:async()=>preferences,set:async value=>Object.assign(preferences,value)},onChanged:{addListener(){}}},runtime:{sendMessage:async({op,data})=>{
    requests.push({op,data});
    if(op==='report_review'){
      if(data.reviewed)report.reviewed_at='2026-12-06T09:02:00+08:00';
      return {result:true};
    }
    if(op==='retry')return {result:{state:'running'}};
    return {result:{report,items:[item,failed],counts:{archived:1,download_error:1},more:false}};
  }}};
  await import('../extension/report.js');
  assert.deepEqual(document.documentElement.dataset,{theme:'dark',font:'large'});
  fields.themeMode.value='light';
  await fields.themeMode.listeners.change();
  assert.equal(preferences.appearance.theme,'light');
  assert.equal(fields.title.textContent,'同步报告');
  assert.match(fields.details.textContent,/2026-11-30 至 2026-12-06/);
  assert.match(fields.body.text,/第十二周作业.*归档新版.*打开学堂.*原位置/);
  assert.match(fields.body.text,/生效日期 · 2026-12-01 21:12.*作业截止 · 2026-12-20 23:59/);
  assert.equal(fields.body.children[0].children[2].children.find(child=>child.href)?.href,item.url);
  assert.equal(requests[0].data.focus,true);
  await fields.review.listeners.click();
  assert.equal(fields.review.textContent,'取消核对标记');
  fields.showAll.checked=true;
  fields.showAll.listeners.change();
  assert.equal(requests.at(-1).data.focus,false);
  await fields.refresh.listeners.click();
  const selection=fields.body.children[1].children[1].children[0].children[0];
  selection.checked=true;
  selection.listeners.change();
  assert.equal(fields.retryFailures.disabled,false);
  await fields.retryFailures.listeners.click();
  assert.deepEqual(requests.at(-1),{op:'retry',data:{id:'first',sources:['failed-file']}});
  assert.equal(location.href,'panel.html');
});

test('all three pages link to the same local navigation and include the complete help guide',()=>{
  const load=name=>readFileSync(new URL(`../extension/${name}`,import.meta.url),'utf8');
  for(const current of ['panel.html','report.html','help.html']){
    const nav=load(current).match(/<nav class="app-nav"[^>]*>([\s\S]+?)<\/nav>/)[1];
    for(const target of ['panel.html#rules','report.html','help.html'])assert.ok(nav.includes(`href="${target}"`));
    assert.match(nav,/href="panel\.html(?:#sync)?"/);
    assert.ok(nav.includes(`href="${current==='panel.html'?'panel.html#sync':current}" aria-current="page"`));
    assert.doesNotMatch(nav,/target="_blank"/);
  }
  assert.match(load('help.html'),/href="USER_GUIDE\.md" download=/);
  assert.match(load('USER_GUIDE.md'),/第一次选择资料目录[\s\S]+Agent 协助[\s\S]+故障排查/);
  assert.match(load('panel.html'),/class="workspace-grid"[\s\S]+<aside id="results"/);
});
