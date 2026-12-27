import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assignmentDates,collect,needsAssignmentDetail,attachmentIdentity,reuseAttachmentSource} from '../extension/learn.js';
import {dateRange,withinRange,rangeLabel} from '../extension/date-range.js';

test('rotating homework queries retain the same attachment without collapsing variants',async()=>{
  const path='/b/wlxt/kczy/zy/student/downloadFile/'+'a'.repeat(20)+'/'+'b'.repeat(65);
  const base='https://learn.tsinghua.edu.cn'+path;
  const file={name:'题目.pdf',estimated:3012};
  const first=await attachmentIdentity(base+'?stamp=x',file);
  assert.equal(first,await attachmentIdentity(base+'?stamp=y',file));
  assert.notEqual(first,await attachmentIdentity(base,{...file,estimated:3100}));
  assert.notEqual(first,await attachmentIdentity(base,{...file,name:'补充.pdf'}));
  assert.notEqual(await attachmentIdentity(base+'?wjid=1',file),await attachmentIdentity(base+'?wjid=2',file));
  const prefix='course:题目:hw:';
  const item={course_id:'course',kind:'题目',title:'题目',published:'2026-12-27',estimated_bytes:3012,
    source:prefix+first,original:file.name,ext:'.pdf'};
  const legacy={source:prefix+path+':'+'c'.repeat(64),relative:'题目.pdf',item:{...item,original:'题目 (1).pdf'}};
  const kept={...item};
  reuseAttachmentSource(kept,[legacy]);
  assert.equal(kept.source,legacy.source);
  const changed={...item,estimated_bytes:3050};
  reuseAttachmentSource(changed,[legacy]);
  assert.equal(changed.source,item.source);
  const ambiguous={...item};
  reuseAttachmentSource(ambiguous,[legacy,{...legacy,relative:'另一份.pdf'}]);
  assert.equal(ambiguous.source,item.source);
});

test('uses explicit dates without substituting submission or grading time',()=>{
  const pending={headers:['作业题目','生效日期','截止日期(GMT+8)'],
    cols:['第十次作业','2026-12-01 21:12','2026-12-20 23:59']};
  assert.deepEqual(assignmentDates(pending,{}),{
    release:'2026-12-01 21:12',label:'生效日期',due:'2026-12-20 23:59',answer:null
  });
  const graded={headers:['作业题目','提交日期','批阅日期'],cols:['第八次作业','2026-11-15 15:51','2026-11-25 16:26']};
  assert.deepEqual(assignmentDates(graded,{'截止日期(GMT+8)':{text:'2026-11-22 23:59'}}),{
    release:null,label:'发布时间',due:'2026-11-22 23:59',answer:null
  });
  assert.deepEqual(assignmentDates(graded,{'生效时间':{text:'2026-11-11 09:00'},'答案发布时间':{text:'2026-11-25 18:00'}}),{
    release:'2026-11-11 09:00',label:'生效日期',due:null,answer:'2026-11-25 18:00'
  });
});

test('seven calendar days in UTC+8, custom end dates, month end and unlimited dates',()=>{
  const time='2026-12-26T16:00:00Z';
  const range=dateRange({period:'7'},Date.parse(time));
  assert.deepEqual(range,{from:'2026-12-21',to:'2026-12-27'});
  assert.equal(rangeLabel({period:'7'},time),'2026-12-21 至 2026-12-27');
  assert.equal(withinRange({published:'2026-12-20 23:59'},range),false);
  assert.equal(withinRange({published:'2026-12-20',updated:'2026-12-21'},range),true);
  assert.equal(withinRange({published:'2026-12-27 23:59'},range),true);
  assert.equal(withinRange({published:'2026-12-28 00:00'},range),false);
  assert.equal(withinRange({kind:'题目',due:'2026-12-20'},range),false);
  assert.equal(withinRange({kind:'答案',due:'2026-12-20'},range),true);
  assert.equal(withinRange({kind:'题目',due:'2026-12-22'},range),true);
  assert.equal(withinRange({published:'2019-12-21'},dateRange({period:'all'})),true);
  assert.equal(withinRange({published:'2026-12-24'},dateRange({period:'custom',start:'2026-12-20',end:'2026-12-23'})),false);
  assert.equal(dateRange({period:'month'},Date.parse('2024-03-31')).from,'2024-02-29');
});

test('old homework is opened only if the question or answer might qualify',()=>{
  const scope={from:'2026-12-21',to:'2026-12-27'};
  const row={headers:['答案发布时间','发布日期','截止日期'],cols:['2026-12-25','2026-10-01','2026-10-10']};
  assert.equal(assignmentDates(row,{}).release,'2026-10-01');
  assert.equal(assignmentDates({headers:['答案发布时间'],cols:['2026-12-25']},{}).release,null);
  assert.equal(needsAssignmentDetail(row,scope),true);
  assert.equal(needsAssignmentDetail(row,{...scope,filters:{kinds:['普通题目']}}),false);
  assert.equal(needsAssignmentDetail(row,{...scope,filters:{kinds:['选做题答案']}}),true);
  row.cols[0]='2026-12-20';
  assert.equal(needsAssignmentDetail(row,scope),false);
  row.cols[0]='';
  assert.equal(needsAssignmentDetail(row,scope),true);
  row.cols[1]='';
  assert.equal(needsAssignmentDetail(row,{...scope,filters:{kinds:['题目']}}),false);
  row.cols[2]='2026-12-22';
  assert.equal(needsAssignmentDetail(row,{...scope,filters:{kinds:['题目']}}),true);
});

test('collect finds a fresh answer on an old assignment without planning its question',async t=>{
  const base='https://learn.tsinghua.edu.cn/f/wlxt/';
  const jobs=base+'jobs';
  const course={id:'test',name:'测试',links:{作业:jobs}};
  const tab={id:1,url:jobs,status:'complete'};
  const visits=[];
  const text=innerText=>({innerText,textContent:innerText,getClientRects:()=>[{}]});
  function row(id,answer){
    return {...text(''),closest:()=>({querySelectorAll:()=>['序号','作业题目','截止日期','答案发布时间'].map(text)}),
      querySelectorAll:s=>s==='td'?[id,'旧作业','2026-10-04',answer].map(text):
        [{...text('旧作业'),href:base+'detail?zyid='+id}]};
  }
  function label(name,value){
    return {...text(name),childElementCount:0,
      parentElement:{innerText:name+'\n'+value,querySelectorAll:()=>[]}};
  }
  const page={
    querySelectorAll(s){
      if(s==='tr')return [row('old','2026-10-20'),row('recent','')];
      if(s==='label,span,p,div,dt,th')return [label('作业说明','旧题'),label('答案说明','新解答'),label('答案发布时间','2026-12-26')];
      return [];
    }
  };
  t.after(()=>{delete globalThis.chrome;delete globalThis.document;delete globalThis.location;});
  globalThis.document=page;
  globalThis.location=new URL(jobs);
  globalThis.chrome={
    tabs:{get:async()=>tab,update:async(_,change)=>{visits.push(change.url);Object.assign(tab,change);}},
    scripting:{executeScript:async({func,args})=>[{result:func(...args)}]}
  };
  const result=await collect(tab,course,{from:'2026-12-21',to:'2026-12-27',filters:{kinds:['答案','题目']}});
  assert.deepEqual(result.warnings,[]);
  assert.deepEqual(visits,[base+'detail?zyid=recent']);
  assert.deepEqual(result.items.map(item=>[item.kind,item.published,item.body]),[['答案','2026-12-26','新解答']]);
});
