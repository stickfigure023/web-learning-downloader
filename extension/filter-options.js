const kinds={课件:'课件',讲义:'讲义',题目:'作业题目',答案:'已发布答案',公告附件:'公告附件',录像:'录像',其他:'其他'};
const sublabels={普通课件:'普通课件',预习:'预习',课堂笔记:'课堂笔记',普通题目:'普通题目',选做题:'选做题',普通答案:'普通答案',选做题答案:'选做题答案'};
const controls=new WeakMap();

function node(tag,text='',className=''){
  const element=document.createElement(tag);
  if(text)element.textContent=text;
  if(className)element.className=className;
  return element;
}

export function mountSelection(field,options,scope,initial,fallback,groups={}){
  const key=field.dataset.key;
  const title=key==='kinds'?'资料类型':'文件格式';
  const inherited=scope==='run'?'沿用课程设置':'沿用全局设置';
  const mode=node('select');
  mode.dataset.selectionMode=key;
  mode.setAttribute('aria-label',`${title}的选择方式`);
  const modes=new Map();
  if(scope!=='global')modes.set('inherit',inherited);
  if(key==='extensions')modes.set('any','不限格式');
  modes.set('choose',key==='kinds'?'选择资料类型':'指定格式');
  for(const [value,label] of modes){
    const option=node('option',label);option.value=value;mode.append(option);
  }
  mode.hidden=modes.size===1;

  const list=node('div','',`filter-checklist${key==='kinds'?' kind-checklist':''}`);
  const values=key==='kinds'?[...Object.keys(kinds).filter(kind=>options.includes(kind)),...options.filter(kind=>!Object.hasOwn(kinds,kind))]:options;
  const boxes=new Map();
  const parents=new Map(Object.entries(groups).flatMap(([parent,members])=>members.map(member=>[member,parent])));
  const addChoice=(container,value,text)=>{
    const label=node('label','','check');
    const box=node('input');box.type='checkbox';box.value=value;box.dataset.choice=value;
    boxes.set(value,box);
    label.append(box,node('span',text));
    container.append(label);
  };
  const standalone=key==='kinds'?node('div','','filter-standalone'):list;
  for(const value of values){
    if(parents.has(value))continue;
    if(Object.hasOwn(groups,value)){
      const group=node('div','','filter-kind-group');
      const sub=node('div','','filter-subtypes');
      addChoice(group,value,`全部${kinds[value]||value}`);
      for(const child of groups[value])addChoice(sub,child,sublabels[child]||child);
      group.append(sub);
      list.append(group);
    }else addChoice(standalone,value,kinds[value]||value);
  }
  if(key==='kinds')list.append(standalone);
  const note=node('small','','filter-note');
  note.setAttribute('role','status');
  const bar=node('div','','filter-selection-bar');
  bar.append(mode,note);
  field.append(bar,list);
  const state={key,title,mode,modes,list,boxes,note,fallback,groups,parents,scope,legacy:[]};
  controls.set(field,state);
  const refresh=()=>{state.legacy=[];showChoices(state);};
  mode.addEventListener('input',refresh);
  list.addEventListener('input',event=>{
    const value=event.target.dataset.choice;
    if(Object.hasOwn(groups,value))for(const child of groups[value])boxes.get(child).checked=event.target.checked;
    syncParents(state);
    refresh();
  });
  restoreSelection(field,initial);
}

function syncParents(state){
  for(const [parent,children] of Object.entries(state.groups)){
    const box=state.boxes.get(parent);
    const count=children.filter(child=>state.boxes.get(child).checked).length;
    box.checked=count===children.length;
    box.indeterminate=count>0&&!box.checked;
  }
}

function chosen(state){
  return [...state.boxes].filter(([value,box])=>box.checked&&!state.boxes.get(state.parents.get(value))?.checked)
    .map(([value])=>value);
}

function showChoices(state){
  const {key,mode,list,note,legacy}=state;
  list.hidden=mode.value!=='choose';
  if(legacy.length){
    note.textContent=`旧填写中含无法选择的值（${legacy.join('、')}），请核对勾选。`;
  }else if(!list.hidden && !chosen(state).length){
    note.textContent=`请至少勾选一种${state.title}。`;
  }else if(mode.value==='inherit'){
    note.textContent=state.modes.get('inherit')==='沿用课程设置'?'每门课用自己的规则，未单独设置时沿用全局。':'沿用全局偏好。';
  }else if(mode.value==='any'){
    note.textContent='接受本扩展支持的所有格式。';
  }else{
    note.textContent=key==='kinds'?(state.scope==='run'?'可单选子类，或勾选整组。':'可单选子类，也可勾选整组。子类根据学堂可见信息识别。'):'只查勾选的文件扩展名。';
  }
}

export function readSelection(field){
  const state=controls.get(field);
  return {mode:state.mode.value,values:chosen(state)};
}

export function restoreSelection(field,raw){
  const state=controls.get(field);
  let value=raw;
  if(typeof value==='string')value=value.trim()?value.trim().split(/[，,、\s]+/):undefined;
  let selection;
  if(value && typeof value.mode==='string' && Array.isArray(value.values) && state.modes.has(value.mode)){
    selection=value;
  }else if(Array.isArray(value)){
    selection={mode:state.key==='extensions'&&!value.length?'any':'choose',values:value};
  }else if(state.modes.has('inherit')){
    selection={mode:'inherit',values:[]};
  }else{
    selection={mode:state.key==='extensions'&&!state.fallback.length?'any':'choose',values:state.fallback};
  }
  state.mode.value=selection.mode;
  const checked=new Set(selection.values.flatMap(value=>Object.hasOwn(state.groups,value)?state.groups[value]:[value]));
  for(const [choice,box] of state.boxes)box.checked=checked.has(choice);
  syncParents(state);
  state.legacy=selection.values.filter(choice=>!state.boxes.has(choice));
  showChoices(state);
}

export function selectionValue(field){
  const state=controls.get(field);
  if(state.mode.value==='inherit')return undefined;
  if(state.mode.value==='any')return [];
  const values=chosen(state);
  if(!values.length){
    showChoices(state);
    throw Error(`请至少勾选一种${state.title}。`);
  }
  return values;
}
