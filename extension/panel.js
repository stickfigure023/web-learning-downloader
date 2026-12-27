import {STATUS_LABELS as labels,itemStatus} from './status-labels.js';
import {initAppearance} from './appearance.js';
import {mountSelection,readSelection,restoreSelection,selectionValue} from './filter-options.js';
import {installerUrl} from './release.js';
import {rangeLabel} from './date-range.js';

void initAppearance();

const $=id=>document.getElementById(id);
const RULE_DRAFT='panelRuleDraft';
const RUN_DRAFT='panelRunDraft';
let settings;
let confirmedSettings;
let filterDefaults={};
let filterChoices;
let directoryPending=false;
let lastReportId;
let ruleDraft=null;
let running=false;
let editorReady=false;
let courseToOpen='';
let savingRules=false;
let ruleSaveTimer;
let ruleSaveError='';
let saveTarget;

const pathKey=path=>path.trim().replaceAll('\\','/').replace(/\/+$/,'').toLowerCase();
const configKey=value=>JSON.stringify({...value,root:pathKey(value.root||'')});

async function call(op,data={}) {
  const response=await chrome.runtime.sendMessage({op,data});
  if(response.error)throw Error(response.error);
  return response.result;
}

function message(text){$('message').textContent=text;}

function formFields(section){
  return [...$(section).querySelectorAll('[data-draft]')];
}

function readDraftFields(...sections){
  return Object.fromEntries(sections.flatMap(formFields).map(field=>[
    field.dataset.draft,isSelection(field)?readSelection(field):field.type==='checkbox'?field.checked:field.value
  ]));
}

function isSelection(field){return field.dataset.key==='kinds'||field.dataset.key==='extensions';}

function displayFilterValue(key,value){
  return key==='max_bytes'?String(value/1_000_000):Array.isArray(value)?value.join('，'):String(value);
}

function restoreDraftFields(values,...sections){
  for(const field of sections.flatMap(formFields)){
    if(!Object.hasOwn(values,field.dataset.draft))continue;
    const value=values[field.dataset.draft];
    if(isSelection(field))restoreSelection(field,value);
    else if(field.type==='checkbox')field.checked=value;
    else if(value===''&&field.dataset.draft.startsWith('global/')&&filterDefaults[field.dataset.key]!==undefined){
      // Older global drafts used a blank value to select the preset.
      field.value=displayFilterValue(field.dataset.key,filterDefaults[field.dataset.key]);
    } else field.value=value;
  }
}

function storeDraft(key,value){
  void chrome.storage.local.set({[key]:value}).catch(error=>message(`草稿保存失败：${error.message}`));
}

function rememberRules(){
  if(!confirmedSettings||!settings)return;
  ruleDraft={
    baseline:JSON.stringify(confirmedSettings),settings,directoryPending,saveTarget,
    values:readDraftFields('setup','settings'),
    courseDetailsOpen:$('courseDetails').open,
    openCourses:[...$('courses').querySelectorAll('[data-course][open]')].map(row=>row.dataset.course)
  };
  storeDraft(RULE_DRAFT,ruleDraft);
  ruleSaveError='';
  queueRuleSave();
  updateSyncBar();
}

function queueRuleSave(){
  window.clearTimeout(ruleSaveTimer);
  if(ruleDraft&&!directoryPending&&!running&&!savingRules&&!ruleSaveError)ruleSaveTimer=window.setTimeout(saveRules,450);
}

function rememberRun(){
  if(!confirmedSettings?.confirmed)return;
  storeDraft(RUN_DRAFT,{
    root:pathKey(confirmedSettings.root),values:readDraftFields('controls'),optionsOpen:$('runOptions').open
  });
}

function filters(node,value,scope){
  node.replaceChildren($('filters').content.cloneNode(true));
  for(const field of node.querySelectorAll('[data-key]')){
    const key=field.dataset.key;
    field.dataset.draft=`${scope}/${key}`;
    if(isSelection(field)){
      mountSelection(field,filterChoices[key],scope,value?.[key],filterDefaults[key],key==='kinds'?filterChoices.kind_groups:{});
      continue;
    }
    if(scope==='global'){
      if(field.options?.[0]?.value==='')field.remove(0);
    }
    const v=value?.[key];
    if(v!==undefined)field.value=displayFilterValue(key,v);
  }
}

function runFilters(){
  filters($('runFilter'),{},'run');
  const period=$('runFilter').querySelector('[data-key="period"]');
  $('runPeriod').replaceChildren(period.closest('label')||period);
  $('quickFilters').replaceChildren(
    $('runFilter').querySelector('[data-key="start"]').closest('.date-range'),
    $('runFilter').querySelector('[data-key="kinds"]')
  );
}

function filterValue(node){
  const result={};
  for(const field of node.querySelectorAll('[data-key]')){
    const k=field.dataset.key;
    if(isSelection(field)){
      const selection=selectionValue(field);
      if(selection!==undefined)result[k]=selection;
      continue;
    }
    const v=field.value.trim();
    if(!v)continue;
    result[k]=k==='max_bytes'?Math.round(Number(v)*1_000_000):v==='true'?true:v==='false'?false:v;
  }
  return result;
}

function node(tag,text=null,cls=null){
  const el=document.createElement(tag);
  if(text!==null)el.textContent=text;
  if(cls)el.className=cls;
  return el;
}

function input(value,title){const e=node('input');e.value=value;e.setAttribute('aria-label',title);return e;}

function ruleFields(target, rules, scope){
  const headings=node('div',null,'rule rule-heading');
  headings.append(...['归档分类','归档目录','文件名模板'].map(text=>node('span',text)));
  target.replaceChildren(headings);
  for(const [kind,rule] of Object.entries(rules)){
    const line=node('div',null,'rule');line.dataset.kind=kind;
    const name=node('span',kind);const folder=input(rule.directory,`${kind}子目录`);folder.placeholder='课程根目录';
    const template=input(rule.template,`${kind}命名模板`);
    folder.dataset.field='directory';template.dataset.field='template';
    folder.dataset.draft=`${scope}/${kind}/directory`;template.dataset.draft=`${scope}/${kind}/template`;
    line.append(name,folder,template);target.append(line);
    if(rule.examples?.length)target.append(node('small',`本地样例：${rule.examples.slice(0,2).join('、')}`));
  }
}

function courseFields(config){
  $('courses').replaceChildren();
  for(const [id,course] of Object.entries(config.courses)){
    const scope=`course/${id}`;
    const details=node('details',null,'course');details.dataset.course=id;
    const heading=node('summary',`${course.name}${course.code?` · ${course.code}`:''}`);
    const destination=node('small',`${course.local_exists===false?'将新建 · ':course.local_exists?'已匹配 · ':''}${course.relative}`);
    heading.append(node('span','已停用','course-status'),destination);details.append(heading);
    const enabled=node('label',null,'check');const check=node('input');check.type='checkbox';check.checked=course.enabled!==false;
    check.dataset.field='enabled';check.dataset.draft=`${scope}/enabled`;enabled.append(check,'同步这门课');details.append(enabled);
    const zipLabel=node('label',null,'check');const zip=node('input');zip.type='checkbox';zip.checked=course.unpack_zip===true;
    zip.dataset.field='unpack_zip';zip.dataset.draft=`${scope}/unpack_zip`;
    zipLabel.append(zip,'按作业编号匹配文件夹并解压 ZIP');
    const label=node('label','相对于资料根目录的课程路径');const rel=input(course.relative,'课程相对路径');rel.dataset.field='relative';rel.dataset.draft=`${scope}/relative`;label.append(rel);details.append(label);
    rel.addEventListener('input',()=>{destination.textContent=rel.value;});
    const local=node('small',typeof course.local_exists==='boolean'&&!config.confirmed?(course.local_exists?'已匹配到所选目录里的课程文件夹':'所选目录没有匹配的文件夹，此处是建议路径'):'');
    const reread=node('button','从此路径读取命名样例','plain');
    reread.dataset.action='read-samples';
    const rules=node('div');
    reread.addEventListener('click',async()=>{
      const relative=rel.value.trim().replaceAll('\\','/');
      reread.disabled=true;
      try{
        const updated=await call('infer',{root:config.root,courses:[{id,name:course.name,semester:config.semester,relative}]});
        if(directoryPending||!details.isConnected||rel.value.trim().replaceAll('\\','/')!==relative)return;
        course.local_exists=true;
        const inferred=updated[id].rules;
        const found=Object.entries(inferred).filter(([,rule])=>rule.examples?.length);
        const names=new Set(found.flatMap(([,rule])=>rule.examples));
        const previous=structuredClone(course.rules);
        for(const row of rules.querySelectorAll('[data-kind]')){
          for(const field of ['directory','template'])previous[row.dataset.kind][field]=row.querySelector(`[data-field="${field}"]`).value;
          previous[row.dataset.kind].examples=inferred[row.dataset.kind]?.examples||[];
        }
        const changed=found.filter(([kind,rule])=>rule.directory!==previous[kind]?.directory||rule.template!==previous[kind]?.template);
        course.rules={...previous,...Object.fromEntries(found)};
        ruleFields(rules,course.rules,scope);
        if(!names.size)local.textContent='此路径没有可用于推断的命名样例，已保留原规则。';
        else if(changed.length)local.textContent=`找到 ${names.size} 个命名样例，已更新${changed.map(([kind])=>kind).join('、')}规则。`;
        else local.textContent=`找到 ${names.size} 个命名样例，与当前规则一致。`;
        rememberRules();
      }catch(error){message(error.message);}
      finally{reread.disabled=false;}
    });
    details.append(local,reread);
    const advanced=node('details');advanced.append(node('summary','高级设置 · 命名、ZIP 与 Agent'));
    advanced.append(zipLabel);
    const agent=node('label','Agent 协助');const choice=node('select');choice.dataset.field='agent';choice.dataset.draft=`${scope}/agent`;
    for(const [v,t] of [['inherit','继承全局默认'],['on','为此课启用'],['off','为此课停用']]){
      const option=node('option',t);option.value=v;choice.append(option);
    }
    choice.value=course.agent||'inherit';agent.append(choice);advanced.append(agent);
    ruleFields(rules,course.rules,scope);advanced.append(rules);
    const overrides=node('details');overrides.append(node('summary','覆盖全局筛选'));
    const wrap=node('div');wrap.className='course-filter';filters(wrap,course.filters,`${scope}/filters`);overrides.append(wrap);advanced.append(overrides);
    details.append(advanced);
    $('courses').append(details);
  }
  filterCourses();
}

function filterCourses(){
  const query=$('courseSearch').value.trim().toLowerCase();
  const rows=[...$('courses').querySelectorAll('[data-course]')];
  for(const row of rows){
    const {name,code}=settings.courses[row.dataset.course];
    const relative=row.querySelector('[data-field="relative"]').value;
    row.hidden=Boolean(query)&&![name,code,relative].some(text=>text?.toLowerCase().includes(query));
  }
  $('courseSearchField').hidden=rows.length<2;
  $('courseSearchEmpty').hidden=!query||rows.some(row=>!row.hidden);
}

function updateSyncBar(){
  const available=Boolean(confirmedSettings?.confirmed);
  $('controls').hidden=!available;
  $('pendingActions').hidden=!available;
  $('sync').disabled=$('scan').disabled=!available||running||Boolean(ruleDraft);
  $('retry').disabled=Boolean(ruleDraft)||running;
  updateSelection();
  const notice=directoryPending?'学期或目录已修改，请在「资料目录与规则」重新读取课程。'
    :ruleSaveError?`未保存 · ${ruleSaveError}`
    :ruleDraft?(running?'同步结束后自动保存。':'正在自动保存…')
    :available?'改动会自动保存。':'请先在「资料目录与规则」读取课程。';
  $('syncContext').hidden=available&&!ruleDraft;
  $('syncContext').textContent=notice;
  $('rulesNotice').textContent=!ruleDraft&&available?'归档规则已保存。':notice;
}

function showSettings(value){
  settings=structuredClone(value);
  directoryPending=false;
  editorReady=true;
  $('setup').hidden=false;
  $('settings').hidden=!value.root;
  $('inference').hidden=value.confirmed||!value.root;
  $('courseSearch').value='';
  filters($('globalFilter'),{...filterDefaults,...value.defaults},'global');
  $('root').value=value.root||'';$('agent').checked=value.agent||false;$('agentDefault').checked=value.agent_default!==false;
  $('termMode').value=value.term_mode||'auto';$('termInput').value=value.explicit_semester?value.semester:'';
  $('termLabel').hidden=$('termMode').value!=='custom';
  $('courseDetails').open=true;
  courseFields(settings);
  updateSyncBar();
}

function restoreRules(draft){
  showSettings(draft.settings);
  restoreDraftFields(draft.values,'setup','settings');
  $('termLabel').hidden=$('termMode').value!=='custom';
  $('courseDetails').open=draft.courseDetailsOpen;
  for(const row of $('courses').querySelectorAll('[data-course]'))row.open=draft.openCourses.includes(row.dataset.course);
  filterCourses();
  if(draft.directoryPending)directoryChanged();
}

function renderRoute(focus=false){
  if(!confirmedSettings)return;
  const rules=location.hash==='#rules';
  $('syncBar').hidden=$('syncView').hidden=rules;
  $('rulesView').hidden=!rules;
  $(rules?'rulesNav':'syncNav').setAttribute('aria-current','page');
  $(rules?'syncNav':'rulesNav').removeAttribute('aria-current');
  document.title=`网络学堂资料同步 · ${rules?'资料目录与规则':'同步'}`;
  if(rules&&!editorReady){
    if(ruleDraft)restoreRules(ruleDraft);
    else showSettings(confirmedSettings);
  }
  if(rules&&courseToOpen){
    $('courseSearch').value=courseToOpen;
    courseToOpen='';
    filterCourses();
    const matching=[...$('courses').querySelectorAll('[data-course]')].filter(row=>!row.hidden);
    if(matching.length===1){
      $('courseDetails').open=true;
      matching[0].open=true;
    }
  }
  updateSyncBar();
  if(focus){
    $(rules?'rulesHeading':'syncHeading').focus({preventScroll:true});
    window.scrollTo(0,0);
  }
}

function clearRunFields(){
  $('runCourses').value='';
  $('runOptions').open=false;
  runFilters();
}

function updateSelection(){
  const selected=$('candidates').querySelectorAll('input:checked').length;
  $('selectedCount').textContent=`已选 ${selected} 项`;
  $('clearSelection').disabled=!selected;
  $('approve').disabled=!selected||Boolean(ruleDraft)||running;
}

function summary(value){
  const wasRunning=running;
  running=value.state==='running';
  if(wasRunning&&!running){
    if(ruleSaveError.includes('同步正在进行'))ruleSaveError='';
    queueRuleSave();
  }
  updateSyncBar();
  if(value.state==='idle'||value.root&&pathKey(value.root)!==pathKey(confirmedSettings.root||''))return;
  if(!running&&/^已开始(?:检查|更新资料)/.test($('message').textContent))message('');
  $('resultEmpty').hidden=true;
  $('runResults').hidden=false;
  const selection=new Set(value.reportId&&value.reportId===lastReportId
    ? [...$('candidates').querySelectorAll('input:checked')].map(input=>input.value) : []);
  lastReportId=value.reportId;
  $('currentReport').hidden=!value.reportId;
  const disabled=value.disabledCourses||[];
  $('disabledRules').hidden=!disabled.length;
  $('disabledRules').dataset.course=disabled.length===1?disabled[0]:'';
  if(value.reportId)$('currentReport').href=`report.html?id=${encodeURIComponent(value.reportId)}`;
  $('warnings').replaceChildren();$('files').replaceChildren();$('candidates').replaceChildren();
  const list=value.results||[]; const counts=new Map();
  for(const item of list)counts.set(item.status,(counts.get(item.status)||0)+1);
  const tally=[...counts].map(([s,n])=>`${labels[s]||s} ${n}`).join('，');
  const progress=running&&value.total?`已处理 ${list.length}/${value.total}`:'';
  $('counts').textContent=[progress,running?(value.course||'正在准备'):'',tally].filter(Boolean).join(' · ')
    || (value.error?'本次未完成。':disabled.length?'有课程已停用。':'本次没有可处理的资料。');
  const dates=rangeLabel(value.filter,value.time);
  const elapsed=Number.isFinite(value.elapsedMs)?`用时 ${(value.elapsedMs/1000).toFixed(2)} 秒`:'';
  if(dates||elapsed)$('counts').append(node('small',[dates,elapsed].filter(Boolean).join(' · ')));
  for(const w of [...(value.error?[value.error]:[]),...(value.warnings||[])])$('warnings').append(node('li',w));
  $('loginLink').hidden=value.state!=='login_required';
  const waiting=value.state==='done'?[...(value.planned||[]),...(value.deferred||[])]:[];
  const candidateSources=new Set(waiting.map(item=>item.source));
  for(const item of waiting){
    const label=node('label',null,'check');const control=node('input');control.type='checkbox';control.value=item.source;
    control.checked=selection.has(item.source);
    control.dataset.regular=String(item.reason==='download'||item.reason==='verify_candidate');
    const info=node('span',`${item.course||item.course_name} · ${item.title}（${labels[item.reason]||item.reason}）`);
    if(item.original && item.original!==item.title)info.append(node('small',item.original));
    if(item.target)info.append(node('small',`预计位置 · ${item.target}`));
    if(item.reason==='verify_candidate')info.append(node('small','本地同名同大小。勾选后下载并比对内容。'));
    if(item.due&&item.reason==='date_ask')info.append(node('small',`作业截止 · ${item.due}`));
    label.append(control,info);$('candidates').append(label);
  }
  $('selectionBar').hidden=!waiting.length;
  $('selectRegular').hidden=!value.planned?.length;
  $('selectHint').hidden=!waiting.length||!value.planned?.length||!value.deferred?.length;
  updateSelection();
  const canRetry=Boolean(lastReportId&&value.state!=='running');
  $('retryItems').replaceChildren();
  const failedItems=canRetry?list.filter(item=>item.status==='download_error'):[];
  $('retryGroup').hidden=!failedItems.length;
  for(const item of failedItems){
    const label=node('label',null,'check');
    const check=node('input');check.type='checkbox';check.value=item.source;
    const details=node('span',`${item.course} · ${item.title}`);
    if(item.error)details.append(node('small',item.error));
    label.append(check,details);$('retryItems').append(label);
  }
  updateRetrySelection();
  for(const item of list.filter(x=>!['known','identical'].includes(x.status)||x.unpacked_path||x.unpack_warning).slice(-90)){
    if(candidateSources.has(item.source))continue;
    if(canRetry&&item.status==='download_error')continue;
    const title=`${item.course} · ${item.title} · ${itemStatus(item)}`;
    const unpacked=item.unpacked_path?`${item.unpacked_reused?'已匹配解压目录':'已解压至'} ${item.unpacked_path}`:'';
    const el=node('li',title);el.append(node('small',[item.path,unpacked,item.published,item.publisher,item.error,item.unpack_warning].filter(Boolean).join(' · ')));$('files').append(el);
  }
}

function directoryChanged(){
  directoryPending=true;
  $('settings').hidden=$('inference').hidden=true;
  updateSyncBar();
  message('目录已更换，请重新读取目录和课程。');
}

function task(button,fn){
  $(button).addEventListener('click',async()=>{
    $(button).disabled=true;message('');
    try{await fn();}catch(error){message(error.message);}
    finally{$(button).disabled=false;if(confirmedSettings)updateSyncBar();}
  });
}

window.addEventListener('hashchange',()=>{
  message('');
  renderRoute(true);
  if(location.hash!=='#rules')void saveRules();
});
$('disabledRules').addEventListener('click',()=>{courseToOpen=$('disabledRules').dataset.course;});
$('courseSearch').addEventListener('input',filterCourses);
$('root').addEventListener('input',()=>{directoryChanged();rememberRules();});
for(const id of ['termMode','termInput'])$(id).addEventListener('input',()=>{
  $('termLabel').hidden=$('termMode').value!=='custom';directoryChanged();rememberRules();
});
$('settings').addEventListener('input',event=>{if(event.target!==$('courseSearch'))rememberRules();});
$('controls').addEventListener('input',rememberRun);
task('browse',async()=>{
  const chosen=await call('pick_folder');
  if(chosen&&pathKey(chosen)!==pathKey($('root').value)){
    $('root').value=chosen;
    directoryChanged();
    rememberRules();
  }
});
task('infer',async()=>{
  const root=$('root').value.trim();if(!root)throw Error('请选择资料目录');
  const termMode=$('termMode').value;
  const term=termMode==='custom'?$('termInput').value.trim():termMode==='current'?'current':'';
  if(termMode==='custom'&&!/^\d{4}-\d{4}[秋春夏]$/.test(term))throw Error('请按示例填写学期，例如 2025-2026夏。');
  message('正在读取已登录的网络学堂课程和本地样例…');
  let online;
  try{online=await call('courses',{root,term});}
  catch(error){if(/登录/.test(error.message))$('loginLink').hidden=false;throw error;}
  $('loginLink').hidden=true;
  const inferred=await call('infer',{root,courses:online.courses});
  if(pathKey(root)!==pathKey($('root').value)||termMode!==$('termMode').value||termMode==='custom'&&term!==$('termInput').value.trim())return;
  if(pathKey(root)===pathKey(settings.root||'')&&settings.semester===online.semester){
    for(const [id,course] of Object.entries(inferred)){
      const saved=settings.courses[id];
      if(saved)inferred[id]={...saved,local_exists:saved.relative===course.relative?course.local_exists:undefined};
    }
  }
  for(const course of online.courses)inferred[course.id].code=course.code;
  showSettings({...settings,root,semester:online.semester,term_mode:termMode,explicit_semester:Boolean(term),confirmed:false,courses:inferred});
  message(`已读取 ${online.semester} 的 ${online.courses.length} 门课，请核对课程目录和命名。`);
  rememberRules();
});
function editorValue(){
  const value=structuredClone(settings);
  for(const element of $('courses').querySelectorAll('[data-course]')){
    const course=value.courses[element.dataset.course];
    for(const field of ['relative','agent'])course[field]=element.querySelector(`[data-field="${field}"]`).value.trim().replaceAll('\\','/');
    course.enabled=element.querySelector('[data-field=enabled]').checked;
    course.unpack_zip=element.querySelector('[data-field=unpack_zip]').checked;
    course.filters=filterValue(element.querySelector('.course-filter'));
    for(const el of element.querySelectorAll('[data-kind]'))for(const field of ['directory','template'])
      course.rules[el.dataset.kind][field]=el.querySelector(`[data-field="${field}"]`).value.trim();
  }
  value.defaults={...filterDefaults,...filterValue($('globalFilter'))};
  value.agent=$('agent').checked;value.agent_default=$('agentDefault').checked;
  value.confirmed=true;
  return value;
}

async function saveRules(){
  window.clearTimeout(ruleSaveTimer);
  if(!ruleDraft||!editorReady||directoryPending||savingRules||running||ruleSaveError)return;
  const draft=ruleDraft;
  savingRules=true;
  let saved;
  try{
    const value=editorValue();
    saveTarget=draft.saveTarget=configKey(value);
    storeDraft(RULE_DRAFT,draft);
    saved=await call('config_save',value);
  }catch(error){
    if(ruleDraft===draft)ruleSaveError=error.message;
  }finally{
    savingRules=false;
    saveTarget=undefined;
  }
  if(saved){
    const changedScope=pathKey(saved.root)!==pathKey(confirmedSettings.root||'')||saved.semester!==confirmedSettings.semester;
    if(changedScope){
      clearRunFields();
      void chrome.storage.local.remove(RUN_DRAFT);
      $('runResults').hidden=true;$('resultEmpty').hidden=false;lastReportId=undefined;
      $('pendingList').replaceChildren();$('pendingMessage').textContent='';
    }else if(!$('selectionBar').hidden&&configKey(saved)!==configKey(confirmedSettings)){
      $('selectionBar').hidden=true;
      $('candidates').replaceChildren();
      $('counts').textContent='归档规则已更新，请重新检查。';
    }
    confirmedSettings=saved;
    $('semester').textContent=saved.semester||'';
    if(ruleDraft===draft){
      settings.confirmed=true;
      settings.root=saved.root;
      ruleDraft=null;
      $('inference').hidden=true;
      void chrome.storage.local.remove(RULE_DRAFT);
    }else{
      ruleDraft.baseline=JSON.stringify(saved);
      delete ruleDraft.saveTarget;
      storeDraft(RULE_DRAFT,ruleDraft);
    }
  }
  updateSyncBar();
  if(ruleDraft!==draft)queueRuleSave();
}

for(const [button,mode] of [['sync','sync'],['scan','scan']])task(button,async()=>{
  if(!confirmedSettings?.confirmed||running||ruleDraft)throw Error('请先完成归档设置，或等待当前任务结束。');
  const courses=$('runCourses').value.split(/[，,、]+/).map(x=>x.trim()).filter(Boolean);
  await call('run',{courses,mode,filter:filterValue($('controls')),
    expectedRoot:confirmedSettings.root,expectedSemester:confirmedSettings.semester});
  message(mode==='scan'?'已开始检查，切换或关闭标签页后也会继续。':'已开始更新资料，切换或关闭标签页后也会继续。');
});
task('approve',async()=>{
  if(ruleDraft)throw Error('请先完成归档设置。');
  const sources=[...$('candidates').querySelectorAll('input:checked')].map(e=>e.value);
  if(!sources.length)throw Error('请选择需要下载的项目');
  await call('approve',{id:lastReportId,sources});message('已开始处理选中的资料。');
});
$('candidates').addEventListener('change',updateSelection);
$('selectRegular').addEventListener('click',()=>{
  for(const input of $('candidates').querySelectorAll('[data-regular="true"]'))input.checked=true;
  updateSelection();
});
$('clearSelection').addEventListener('click',()=>{
  for(const input of $('candidates').querySelectorAll('input:checked'))input.checked=false;
  updateSelection();
});
function updateRetrySelection(){
  const selected=$('retryItems').querySelectorAll('input:checked').length;
  if($('clearRetrySelection'))$('clearRetrySelection').disabled=!selected;
}
$('retryItems').addEventListener('change',updateRetrySelection);
$('selectAllRetry')?.addEventListener('click',()=>{
  for(const input of $('retryItems').querySelectorAll('input'))input.checked=true;
  updateRetrySelection();
});
$('clearRetrySelection')?.addEventListener('click',()=>{
  for(const input of $('retryItems').querySelectorAll('input:checked'))input.checked=false;
  updateRetrySelection();
});
task('retry',async()=>{
  if(ruleDraft)throw Error('请先完成归档设置。');
  const sources=[...$('retryItems').querySelectorAll('input:checked')].map(input=>input.value);
  if(!sources.length)throw Error('请勾选要重试的失败项。');
  await call('retry',{id:lastReportId,sources});
  message('正在重试选中的失败项。');
});

task('copyPending',async()=>{
  const rows=await call('pending_summary');
  if(!rows.length){$('pendingMessage').textContent='当前目录没有待分类资料。';return;}
  const content=rows.map(({course,title,original,candidates})=>[
    `${course} · ${title}`,original?`原文件名 ${original}`:'',
    `候选 ${Object.entries(candidates).map(([kind,path])=>`${kind} → ${path||'课程根目录'}`).join('；')}`
  ].filter(Boolean).join('\n')).join('\n\n');
  await navigator.clipboard.writeText(`请根据以下标题、原文件名和候选目录建议归类。逐条给出理由，信息不足时请注明。\n\n${content}`);
  $('pendingMessage').textContent=`已复制 ${rows.length} 项待分类资料。`;
});

task('readPending',async()=>{
  const root=confirmedSettings.root;
  const rows=await call('pending_summary');
  if(confirmedSettings.root!==root)return;
  const list=$('pendingList');list.replaceChildren();
  $('pendingMessage').textContent=rows.length?`显示最近 ${rows.length} 项。`:'当前目录没有待分类资料。';
  for(const item of rows){
    const row=node('div',null,'pending-row');
    row.append(node('strong',`${item.course} · ${item.title}`));
    if(item.original&&item.original!==item.title)row.append(node('small',item.original));
    const category=node('select');category.setAttribute('aria-label',`${item.title}的归档分类`);
    const choose=node('option','选择归档分类');choose.value='';category.append(choose);
    for(const [kind,path] of Object.entries(item.candidates)){
      const option=node('option',`${kind} · ${path||'课程根目录'}`);option.value=kind;category.append(option);
    }
    const apply=node('button','确认归类','plain');
    apply.addEventListener('click',async()=>{
      if(!category.value){$('pendingMessage').textContent='请先选择归档分类。';return;}
      apply.disabled=true;
      try{
        const result=await call('manual_classify',{root,source:item.source,kind:category.value});
        row.replaceChildren(node('small',`已归档 · ${result.path}`));
        $('pendingMessage').textContent=result.warning||'记录已保存到同步历史。';
      }catch(error){$('pendingMessage').textContent=error.message;apply.disabled=false;}
    });
    row.append(category,apply);list.append(row);
  }
});

let watchingStatus=false;
let bufferedStatus;
const isMac=/Mac|Macintosh/i.test(globalThis.navigator?.userAgent||globalThis.navigator?.platform||'');
async function initialize(){
  if(isMac){
    $('installerLink').href='help.html#install';
    $('installerLink').textContent='查看 macOS 安装说明';
    $('root').placeholder='例如 /Users/你的用户名/Documents/2026-2027秋';
  }else if(installerUrl)$('installerLink').href=installerUrl;
  if(!watchingStatus){
    chrome.storage.onChanged.addListener(changes=>{
      if(!changes.status?.newValue)return;
      if(confirmedSettings)summary(changes.status.newValue);
      else bufferedStatus=changes.status.newValue;
    });
    watchingStatus=true;
  }
  const expected=chrome.runtime.getManifest().version;
  let initial,drafts;
  try{
    [initial,drafts]=await Promise.all([call('startup'),chrome.storage.local.get([RULE_DRAFT,RUN_DRAFT,'status'])]);
  }catch(error){
    $('connection').hidden=false;
    $('hostStatus').textContent=error.message.includes('本地操作不存在')?`已装旧版归档程序。请安装 ${expected} 版。`
      : isMac
        ? `Chrome 尚未连接本地归档程序。请先在项目目录运行 ./install-macos.sh 注册 macOS 本地组件，再重新检测。（详情：${error.message}）`
        : `Chrome 尚未连接本地归档程序。请先安装 Windows 组件，再重新检测。（详情：${error.message}）`;
    return;
  }
  const {local,config:saved,schema}=initial;
  const compatible=local.version===expected||expected==='0.2.5'&&['0.1.14','0.2.0','0.2.1','0.2.2','0.2.3','0.2.4'].includes(local.version);
  if(!compatible){
    $('connection').hidden=false;$('hostStatus').textContent=`版本需要配套更新。扩展 ${expected}，本地归档程序 ${local.version}。`;
    return;
  }
  $('connection').hidden=true;
  filterDefaults=schema.defaults;
  filterChoices=schema;
  confirmedSettings=saved;
  $('semester').textContent=saved.semester||'';
  const rules=drafts[RULE_DRAFT];
  ruleDraft=rules&&(rules.baseline===JSON.stringify(saved)||rules.saveTarget===configKey(saved))?rules:null;
  editorReady=false;
  clearRunFields();
  const run=drafts[RUN_DRAFT];
  if(saved.root&&run?.root===pathKey(saved.root)){
    restoreDraftFields(run.values,'controls');
    $('runOptions').open=run.optionsOpen;
  }
  if(!saved.confirmed&&!location.hash)history.replaceState(null,'','#rules');
  if(ruleDraft)restoreRules(ruleDraft);
  renderRoute(location.hash==='#rules');
  summary(bufferedStatus||drafts.status||{state:'idle'});
  bufferedStatus=undefined;
  queueRuleSave();
}
task('checkHost',initialize);
try{await initialize();}catch(error){message(error.message);}
