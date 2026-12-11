import assert from 'node:assert/strict';
import {test} from 'node:test';

class Field {
  children=[];
  dataset={};
  listeners={};
  value='';
  type='text';
  hidden=false;
  open=false;
  isConnected=true;
  setAttribute(){}
  removeAttribute(){}
  focus(){globalThis.document.activeElement=this;}
  remove(index){this.options.splice(index,1);}
  append(...children){
    for(const child of children.filter(child=>child instanceof Field)){
      if(child.parent)child.parent.children=child.parent.children.filter(value=>value!==child);
      child.parent=this;this.children.push(child);
    }
  }
  replaceChildren(...children){this.children=[];this.append(...children);}
  closest(selector){
    for(let field=this;field;field=field.parent)if(selector==='.date-range'&&field.className==='date-range')return field;
    return null;
  }
  addEventListener(name,listener){this.listeners[name]=listener;}
  querySelectorAll(selector){
    const match=field=>{
      if(selector==='.course-filter')return field.className==='course-filter';
      if(selector==='input:checked')return field.type==='checkbox'&&field.checked;
      const [,attribute,quoted,unquoted]=selector.match(/^\[data-([\w-]+)(?:=(?:"([^"]+)"|([\w-]+)))?\]/);
      const value=quoted??unquoted;
      const key=attribute.replace(/-([a-z])/g,(_,letter)=>letter.toUpperCase());
      return key in field.dataset && (value===undefined||field.dataset[key]===value)
        && (!selector.endsWith('[open]')||field.open);
    };
    return this.children.flatMap(field=>[...(match(field)?[field]:[]),...field.querySelectorAll(selector)]);
  }
  querySelector(selector){return this.querySelectorAll(selector)[0];}
}

function popupDocument(){
  const fields=Object.fromEntries('setup settings controls root runCourses agent agentDefault courseDetails courses globalFilter runFilter runPeriod quickFilters runOptions inference semester message filters results resultEmpty runResults warnings files candidates counts approve retryGroup retryItems retry sync scan setupAgain browse infer save currentReport disabledRules termMode termInput termLabel connection installerLink hostStatus checkHost pendingActions pendingMessage copyPending readPending pendingList loginLink syncBar syncContext syncView rulesView syncNav rulesNav rulesHeading syncHeading rulesNotice courseSearch courseSearchField courseSearchEmpty selectionBar selectedCount selectRegular selectHint clearSelection'.split(' ').map(id=>[id,new Field()]));
  fields.runResults.hidden=true;
  fields.setup.append(fields.root,fields.termMode,fields.termInput);
  fields.controls.append(fields.runCourses,fields.runPeriod,fields.quickFilters,fields.runOptions);
  fields.runOptions.append(fields.runFilter);
  fields.settings.append(fields.globalFilter,fields.agent,fields.agentDefault,fields.courseDetails);
  fields.courseDetails.append(fields.courses);
  for(const id of ['root','agent','agentDefault','runCourses'])fields[id].dataset.draft=id;
  fields.agent.type=fields.agentDefault.type='checkbox';
  fields.filters.content={cloneNode(){
    const fragment=new Field();
    const dates=new Field();dates.className='date-range';fragment.append(dates);
    for(const key of ['period','start','end','kinds','extensions','max_bytes']){
      const child=new Field();child.dataset.key=key;(['start','end'].includes(key)?dates:fragment).append(child);
      if(key==='period')child.options=[{value:'',textContent:'继承'},{value:'month',textContent:'最近一个月'},{value:'14',textContent:'最近 14 天'}];
    }
    return fragment;
  }};
  return {fields,createElement:()=>new Field(),getElementById:id=>fields[id]};
}

test('rule edits save automatically, restore across reloads, and explain blocked sync',async()=>{
  const course={name:'抽象代数',relative:'抽象代数',agent:'inherit',filters:{},
    rules:{题目:{directory:'作业/questions',template:'{title}-题目'},
      答案:{directory:'作业',template:'{title}-答案',examples:['误判课件-答案.pdf']}}};
  let config={root:'C:/资料/2026-2027秋',semester:'2026-2027秋',confirmed:true,defaults:{period:'14'},
    courses:{test:course,ode:{...course,name:'常微分方程',relative:'常微分方程',code:'ODE-01'}}};
  const original=config.courses.test.rules.题目.template;
  let recentStatus={state:'idle'};
  const stored={};
  let rereadExamples=[];
  let hostVersion='old';
  let ran;
  let releaseSave;
  let holdSave=false;
  let statusListener;
  const schema={defaults:{period:'month',max_bytes:100_000_000,kinds:['课件','题目'],extensions:[]},
    kinds:['课件','普通课件','预习','课堂笔记','题目','普通题目','选做题','录像'],
    kind_groups:{课件:['普通课件','预习','课堂笔记'],题目:['普通题目','选做题']},extensions:['.pdf','.pptx']};
  globalThis.chrome={
    storage:{local:{get:async()=>structuredClone({...stored,status:recentStatus}),set:async value=>Object.assign(stored,structuredClone(value)),
      remove:async key=>{delete stored[key];}},onChanged:{addListener(listener){statusListener=listener;}}},
    runtime:{getManifest:()=>({version:'0.2.0'}),sendMessage:async({op,data})=>{
      if(op==='startup')return {result:{local:{version:hostVersion},config:structuredClone(config),schema}};
      if(op==='config_save'){
        if(holdSave){holdSave=false;await new Promise(resolve=>{releaseSave=resolve;});}
        if(data.courses.test?.rules.题目.template==='{invalid}')return {error:'命名模板含未知变量。'};
        config=structuredClone(data);
      }
      if(op==='run'){ran=structuredClone(data);return {result:{state:'running'}};}
      if(op==='courses')return {result:{semester:'2025-2026夏',courses:[{id:'new',name:'程序设计'}]}};
      if(op==='infer'&&data.courses[0].relative)return {result:{test:{rules:{课件:{directory:'第{number_cn}讲',template:'{title}',examples:rereadExamples}}}}};
      if(op==='infer')return {result:{new:{...course,name:'程序设计',relative:'程序设计'}}};
      return {result:op==='status'?recentStatus:structuredClone(config)};
    }}
  };
  let count=0;
  let hashchange;
  let timers;
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  async function flushTimers(){
    const pending=[...timers.values()];
    timers.clear();
    await Promise.all(pending.map(run=>run()));
  }
  function publishStatus(value){statusListener({status:{newValue:value}});}
  function navigate(hash){location.hash=hash;hashchange();}
  async function open(hash=''){
    globalThis.document=popupDocument();
    globalThis.location={hash};
    globalThis.history={replaceState(_state,_unused,hash){location.hash=hash;}};
    timers=new Map();
    globalThis.window={addEventListener(_event,listener){hashchange=listener;},scrollTo(){},
      setTimeout(callback){const id=Symbol();timers.set(id,callback);return id;},clearTimeout(id){timers.delete(id);}};
    await import(`../extension/panel.js?popup=${++count}`);
    return document.fields;
  }
  let panel=await open();
  assert.equal(panel.connection.hidden,false);
  assert.match(panel.hostStatus.textContent,/版本需要配套更新/);
  hostVersion='0.1.14';
  await panel.checkHost.listeners.click();
  assert.equal(panel.connection.hidden,true);
  assert.equal(panel.syncBar.hidden,false);
  assert.equal(panel.rulesView.hidden,true);
  assert.equal(panel.courses.children.length,0);
  navigate('#rules');
  assert.equal(panel.syncView.hidden,true);
  assert.equal(panel.rulesView.hidden,false);
  assert.equal(document.activeElement,panel.rulesHeading);
  panel.courseSearch.value='ODE-01';
  panel.courseSearch.listeners.input();
  panel.settings.listeners.input({target:panel.courseSearch});
  assert.equal(panel.courses.children[0].hidden,true);
  assert.equal(panel.courses.children[1].hidden,false);
  assert.equal(stored.panelRuleDraft,undefined);
  panel.courseSearch.value='';
  panel.courseSearch.listeners.input();
  const globalPeriod=panel.globalFilter.querySelector('[data-key="period"]');
  assert.equal(globalPeriod.value,'14');
  assert.ok(globalPeriod.options.every(option=>option.value!==''));
  assert.equal(panel.globalFilter.querySelector('[data-key="max_bytes"]').value,'100');
  assert.equal(panel.globalFilter.querySelector('[data-selection-mode="extensions"]').value,'any');
  assert.equal(panel.globalFilter.querySelector('[data-choice="课件"]').checked,true);
  assert.equal(panel.globalFilter.querySelector('[data-choice="预习"]').checked,true);
  assert.equal(panel.globalFilter.querySelector('[data-choice="录像"]').checked,false);
  navigate('#sync');
  assert.equal(panel.syncView.hidden,false);
  assert.equal(document.activeElement,panel.syncHeading);
  assert.equal(panel.quickFilters.querySelector('[data-selection-mode="kinds"]').value,'inherit');
  await panel.scan.listeners.click();
  assert.deepEqual(ran.filter,{});
  const typeMode=panel.quickFilters.querySelector('[data-selection-mode="kinds"]');
  typeMode.value='choose';typeMode.listeners.input();
  ran=undefined;
  await panel.scan.listeners.click();
  assert.equal(ran,undefined);
  assert.match(panel.message.textContent,/至少勾选一种资料类型/);
  panel.quickFilters.querySelector('[data-choice="题目"]').checked=true;
  panel.runFilter.querySelector('[data-selection-mode="extensions"]').value='any';
  await panel.scan.listeners.click();
  assert.deepEqual(ran.filter,{kinds:['题目'],extensions:[]});
  const kindsField=panel.quickFilters.querySelector('[data-key="kinds"]');
  const kindsList=kindsField.children[1];
  const allHomework=kindsField.querySelector('[data-choice="题目"]');
  allHomework.checked=false;kindsList.listeners.input({target:allHomework});
  const preview=kindsField.querySelector('[data-choice="预习"]');
  preview.checked=true;kindsList.listeners.input({target:preview});
  assert.equal(kindsField.querySelector('[data-choice="课件"]').indeterminate,true);
  await panel.scan.listeners.click();
  assert.deepEqual(ran.filter,{kinds:['预习'],extensions:[]});
  const runPeriod=panel.runPeriod.querySelector('[data-key="period"]');
  assert.equal(runPeriod.options[0].value,'');
  runPeriod.value='custom';
  panel.runCourses.value='抽象代数';
  panel.quickFilters.querySelector('[data-key="start"]').value='2026-11-20';
  await panel.scan.listeners.click();
  assert.deepEqual(ran.filter,{period:'custom',start:'2026-11-20',kinds:['预习'],extensions:[]});
  panel.runOptions.open=true;
  panel.controls.listeners.input();
  stored.panelRunDraft.values['run/kinds']='预习';
  navigate('#rules');
  panel.courses.querySelector('[data-course]').open=true;
  panel.courses.querySelector('[data-field="template"]').value='第{number}周作业-题目';
  panel.settings.listeners.input({target:panel.courses.querySelector('[data-field="template"]')});
  const firstCourse=panel.courses.querySelector('[data-course]');
  const reread=firstCourse.querySelector('[data-action="read-samples"]');
  const rulesList=firstCourse.children.flatMap(child=>child.children).find(child=>child.querySelector('[data-kind="答案"]'));
  assert.ok(rulesList.children.some(child=>child.textContent?.includes('误判课件')));
  await reread.listeners.click();
  assert.ok(firstCourse.children.some(line=>line.textContent?.includes('已保留原规则')));
  assert.equal(firstCourse.querySelector('[data-kind="答案"]').querySelector('[data-field="directory"]').value,'作业');
  assert.ok(!rulesList.children.some(child=>child.textContent?.includes('误判课件')));
  rereadExamples=['第一讲/','第二讲/'];
  await reread.listeners.click();
  assert.ok(firstCourse.children.some(line=>line.textContent?.includes('找到 2 个命名样例')));
  assert.equal(firstCourse.querySelector('[data-kind="课件"]').querySelector('[data-field="directory"]').value,'第{number_cn}讲');
  await reread.listeners.click();
  assert.ok(firstCourse.children.some(line=>line.textContent?.includes('与当前规则一致')));
  stored.panelRuleDraft.values['global/period']=''; // A pending draft left from the old global “inherit” option.
  recentStatus={state:'done',root:config.root,reportId:'trial-id',results:[],warnings:[],
    planned:[{source:'normal',title:'讲义',reason:'download',course:'抽象代数'}],
    deferred:[{source:'large',title:'资料包',reason:'size_ask',course:'抽象代数'}]};

  panel=await open();
  assert.equal(panel.resultEmpty.hidden,true);
  assert.equal(panel.runResults.hidden,false);
  assert.equal(panel.currentReport.href,'report.html?id=trial-id');
  assert.equal(panel.selectionBar.hidden,false);
  assert.equal(panel.selectHint.hidden,false);
  assert.equal(panel.approve.disabled,true);
  panel.selectRegular.listeners.click();
  assert.equal(panel.selectedCount.textContent,'已选 1 项');
  assert.deepEqual(panel.candidates.querySelectorAll('input:checked').map(item=>item.value),['normal']);
  assert.equal(panel.sync.disabled,true);
  assert.equal(panel.rulesView.hidden,true);
  navigate('#rules');
  assert.equal(panel.selectedCount.textContent,'已选 1 项');
  panel.clearSelection.listeners.click();
  assert.equal(panel.selectedCount.textContent,'已选 0 项');
  assert.equal(panel.globalFilter.querySelector('[data-key="period"]').value,'month');
  assert.equal(config.defaults.period,'14');
  assert.equal(panel.runCourses.value,'抽象代数');
  assert.equal(panel.quickFilters.querySelector('[data-choice="课件"]').checked,false);
  assert.equal(panel.quickFilters.querySelector('[data-choice="课件"]').indeterminate,true);
  assert.equal(panel.quickFilters.querySelector('[data-choice="预习"]').checked,true);
  assert.equal(panel.quickFilters.querySelector('[data-key="start"]').value,'2026-11-20');
  assert.equal(panel.runPeriod.querySelector('[data-key="period"]').value,'custom');
  assert.equal(panel.runOptions.open,true);
  assert.equal(panel.courses.querySelector('[data-course]').open,true);
  assert.equal(panel.courses.querySelector('[data-field="template"]').value,'第{number}周作业-题目');
  assert.equal(config.courses.test.rules.题目.template,original);
  navigate('#sync');
  await tick();
  assert.equal(location.hash,'#sync');
  assert.equal(panel.rulesView.hidden,true);
  assert.equal(config.defaults.period,'month');
  assert.equal(config.defaults.max_bytes,100_000_000);
  assert.equal(config.courses.test.rules.题目.template,'第{number}周作业-题目',panel.message.textContent);
  assert.equal(stored.panelRuleDraft,undefined);
  assert.equal(panel.sync.disabled,false);
  assert.equal(panel.selectionBar.hidden,true);

  navigate('#rules');
  const nameInput=panel.courses.querySelector('[data-field="template"]');
  const changeName=value=>{nameInput.value=value;panel.settings.listeners.input({target:nameInput});};
  changeName('{invalid}');
  await flushTimers();
  assert.match(panel.rulesNotice.textContent,/未保存.*未知变量/);
  assert.equal(panel.sync.disabled,true);
  publishStatus({state:'running',root:config.root});
  changeName('修改中的题目');
  await flushTimers();
  assert.match(panel.rulesNotice.textContent,/同步结束后/);
  assert.equal(config.courses.test.rules.题目.template,'第{number}周作业-题目');
  publishStatus({state:'done',root:config.root});
  holdSave=true;
  const firstSave=flushTimers();
  changeName('最后填写的题目');
  releaseSave();
  await firstSave;
  assert.equal(panel.sync.disabled,true);
  await flushTimers();
  assert.equal(config.courses.test.rules.题目.template,'最后填写的题目');
  assert.equal(panel.rulesNotice.textContent,'归档规则已保存。');

  const oldRoot=config.root;
  navigate('#rules');
  panel.root.value='C:/资料/2025-2026夏';
  panel.root.listeners.input();
  panel=await open();
  assert.equal(panel.rulesView.hidden,true);
  assert.equal(panel.controls.hidden,false);
  assert.equal(panel.sync.disabled,true);
  navigate('#rules');
  assert.equal(panel.root.value,'C:/资料/2025-2026夏');
  assert.equal(panel.runResults.hidden,false);
  assert.match(panel.rulesNotice.textContent,/重新读取/);
  navigate('#sync');
  ran=undefined;
  await panel.scan.listeners.click();
  assert.equal(ran,undefined);
  assert.equal(config.root,oldRoot);
  navigate('#rules');
  await panel.infer.listeners.click();
  panel=await open('#rules');
  assert.equal(panel.rulesView.hidden,false);
  assert.equal(panel.settings.hidden,false);
  assert.equal(panel.courses.querySelector('[data-field="relative"]').value,'程序设计');
  assert.equal(panel.controls.hidden,false);
  await flushTimers();
  panel=await open();
  assert.equal(panel.runCourses.value,'');
  assert.equal(panel.quickFilters.querySelector('[data-key="start"]').value,'');

  config={root:'',confirmed:false,defaults:{},courses:{}};
  panel=await open();
  assert.equal(panel.rulesView.hidden,false);
  assert.equal(location.hash,'#rules');
  assert.equal(panel.sync.disabled,true);
  assert.equal(panel.scan.disabled,true);
  assert.equal(panel.controls.hidden,true);
  assert.equal(panel.setup.hidden,false);

  config={root:oldRoot,confirmed:true,defaults:{},courses:{test:course,ode:{...course,name:'常微分方程',relative:'常微分方程',enabled:false}}};
  recentStatus={state:'done',root:oldRoot,reportId:'disabled-report',disabledCourses:['常微分方程'],warnings:['课程已停用']};
  panel=await open();
  assert.equal(panel.disabledRules.hidden,false);
  assert.match(panel.counts.textContent,/停用/);
  panel.disabledRules.listeners.click();
  navigate('#rules');
  assert.equal(panel.courseSearch.value,'常微分方程');
  assert.equal(panel.courses.children[0].hidden,true);
  assert.equal(panel.courses.children[1].open,true);
});
