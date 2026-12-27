import {STATUS_LABELS,itemStatus} from './status-labels.js';
import {initAppearance} from './appearance.js';
import {rangeLabel} from './date-range.js';

void initAppearance();

const $=id=>document.getElementById(id);
const states={done:'已完成',error:'失败',login_required:'登录失效',running:'进行中',interrupted:'未完成'};
const origins={button:'面板',approval:'确认后下载',agent:'Agent',retry:'重试失败项'};
const dateFormat=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'medium'});
const id=new URLSearchParams(location.search).get('id');
let offset=0;
let shown;
let loadId=0;
const selectedFailures=new Set();

function cell(tag,text){
  const element=document.createElement(tag);
  element.textContent=text??'';
  return element;
}

function time(value){return value?dateFormat.format(new Date(value)):'—';}
function mode(report){return {scan:'仅检查',classify:'重新归类'}[report.options.mode]||'同步';}

async function call(op,data={}){
  const response=await chrome.runtime.sendMessage({op,data});
  if(!response || response.error)throw Error(response?.error||'无法读取本机同步记录');
  return response.result;
}

function tableHead(labels){
  const row=cell('tr');
  for(const label of labels)row.append(cell('th',label));
  $('head').replaceChildren(row);
  $('body').replaceChildren();
}

function showHistory(data){
  $('title').textContent='同步历史';
  $('back').hidden=true;
  $('metadata').hidden=true;
  $('empty').textContent='暂无同步记录。下一次检查或同步后会在这里看到报告。';
  $('empty').hidden=data.reports.length>0;
  tableHead(['开始时间','学期与任务','资料目录','状态','核对']);
  for(const report of data.reports){
    const row=cell('tr');
    const reportLink=cell('a',time(report.started_at));
    reportLink.href=`?id=${encodeURIComponent(report.id)}`;
    const linkCell=cell('td');linkCell.append(reportLink);
    const task=cell('td',[report.semester,mode(report),origins[report.options.origin]].filter(Boolean).join(' · '));
    if(report.options.courses.length)task.append(cell('small',report.options.courses.join('、')));
    row.append(linkCell,task,cell('td',report.root||'尚未选择目录'),
      cell('td',states[report.state]),cell('td',report.reviewed_at?'已核对':'待核对'));
    $('body').append(row);
  }
}

function showReport(data){
  shown=data.report;
  $('title').textContent=`${mode(shown)}报告`;
  $('metadata').hidden=false;
  $('back').hidden=false;
  $('details').textContent=[time(shown.started_at),shown.semester,origins[shown.options.origin],states[shown.state],
    rangeLabel(shown.options.filter,shown.started_at),
    shown.reviewed_at?`已核对 ${time(shown.reviewed_at)}`:''].filter(Boolean).join(' · ');
  $('root').textContent=[shown.root,shown.options.courses.join('、')].filter(Boolean).join(' · ');
  const counts=Object.entries(data.counts).map(([status,count])=>`${STATUS_LABELS[status]||status} ${count}`);
  $('counts').textContent=counts.join('、')||'本次没有记录到资料条目。';
  const warnings=[shown.error,...(shown.warnings||[])].filter(Boolean);
  $('warnings').replaceChildren(...warnings.map(message=>cell('li',message)));
  $('warnings').hidden=!warnings.length;
  $('review').hidden=!shown.finished_at;
  $('retryFailures').hidden=!shown.finished_at||!data.counts.download_error;
  $('retryFailures').disabled=!selectedFailures.size;
  $('review').textContent=shown.reviewed_at?'取消核对标记':'标记为已核对';
  $('empty').textContent=$('showAll').checked?'本次没有资料条目。':'没有新增、变更或待处理条目。';
  $('empty').hidden=data.items.length>0;
  tableHead(['课程与资料','结果','来源','归档位置']);
  for(const item of data.items){
    const row=cell('tr');
    const material=cell('td',item.title||'未命名资料');
    material.append(cell('small',[item.course,item.category||item.kind,item.original].filter(Boolean).join(' · ')));
    const outcome=cell('td',itemStatus(item));
    if(shown.finished_at&&item.status==='download_error'){
      const label=cell('label');label.className='check';
      const check=cell('input');check.type='checkbox';check.ariaLabel=`重试 ${item.title}`;
      check.checked=selectedFailures.has(item.source);
      check.addEventListener('change',()=>{
        if(check.checked)selectedFailures.add(item.source);else selectedFailures.delete(item.source);
        $('retryFailures').disabled=!selectedFailures.size;
      });
      const text=cell('span','选择重试');
      label.append(check,text);outcome.append(label);
    }
    if(item.recorded_at)outcome.append(cell('small',time(item.recorded_at)));
    if(item.status==='verify_candidate')outcome.append(cell('small','本地同名同大小，尚未比对学堂文件内容。'));
    if(item.status==='known')outcome.append(cell('small','学堂版本信息与台账一致，本次未重新下载。'));
    if(item.error||item.unpack_warning)outcome.append(cell('small',item.error||item.unpack_warning));
    if(item.browser_evidence)outcome.append(cell('small',item.browser_evidence));
    const dateLabel=item.date_label||'发布时间';
    const source=cell('td',item.published?`${dateLabel} · ${item.published}`:`${dateLabel}未显示`);
    if(item.due)source.append(cell('small',`作业截止 · ${item.due}`));
    if(item.date_reason==='deadline_before_window')outcome.append(cell('small','作业截止日期早于本次筛选范围'));
    source.append(cell('small',item.publisher||'发布者未显示'));
    if(item.url){
      const link=cell('a','打开学堂');link.href=item.url;link.target='_blank';link.rel='noopener noreferrer';
      source.append(link);
    }
    const dest=cell('td',item.path||item.target_preview||'—');
    if(!item.path&&item.target_preview)dest.append(cell('small','预计位置'));
    if(item.previous_path)dest.append(cell('small',`原位置 ${item.previous_path}`));
    if(item.unpacked_path)dest.append(cell('small',`解压目录 ${item.unpacked_path}`));
    row.append(material,outcome,source,dest);
    $('body').append(row);
  }
}

async function load(){
  const request=++loadId;
  $('message').textContent='正在读取同步记录…';
  $('previous').disabled=true;
  $('next').disabled=true;
  try{
    const data=await (id?call('report_get',{id,offset,focus:!$('showAll').checked}):call('report_list',{offset}));
    if(request!==loadId)return;
    if(id)showReport(data);else showHistory(data);
    const limit=id?60:25;
    $('page').textContent=`第 ${Math.floor(offset/limit)+1} 页`;
    $('previous').disabled=offset===0;
    $('next').disabled=!data.more;
    $('message').textContent='';
  }catch(error){if(request===loadId)$('message').textContent=error.message;}
}

$('refresh').addEventListener('click',load);
$('showAll').addEventListener('change',()=>{offset=0;void load();});
$('previous').addEventListener('click',()=>{offset=Math.max(0,offset-(id?60:25));void load();});
$('next').addEventListener('click',()=>{offset+=id?60:25;void load();});
$('retryFailures').addEventListener('click',async()=>{
  $('retryFailures').disabled=true;
  try {
    await call('retry',{id,sources:[...selectedFailures]});
    selectedFailures.clear();
    location.href='panel.html';
  }catch(error){$('message').textContent=error.message;$('retryFailures').disabled=!selectedFailures.size;}
});
$('review').addEventListener('click',async()=>{
  $('review').disabled=true;
  try{await call('report_review',{id,reviewed:!shown.reviewed_at});await load();}
  catch(error){$('message').textContent=error.message;}
  finally{$('review').disabled=false;}
});
await load();
