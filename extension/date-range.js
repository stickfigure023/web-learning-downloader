// Match web_learning.window. School timestamps are calendar dates in UTC+8.
const isoDay = date => date.toISOString().slice(0,10);

export function dateRange(filters={}, time=Date.now()) {
  const period=filters.period||'month';
  if(period==='all')return {from:'0001-01-01',to:'9999-12-31'};
  if(period==='custom')return {from:filters.start,to:filters.end};
  const start=new Date(time+8*3600*1000);
  const to=isoDay(start);
  if(period==='month'){
    const day=start.getUTCDate();
    start.setUTCDate(0);
    start.setUTCDate(Math.min(day,start.getUTCDate()));
  }else{
    start.setUTCDate(start.getUTCDate()-Number(period)+1);
  }
  return {from:isoDay(start),to};
}

// Return false only when a date rules the item out. The host handles unknown dates.
export function withinRange({published,updated,kind,due},{from,to}) {
  const latest=[published,updated].filter(Boolean).map(s=>s.slice(0,10)).sort().at(-1);
  if(latest)return (!from||latest>=from)&&(!to||latest<=to);
  return !(kind==='题目' && due && from && due.slice(0,10)<from);
}

export function rangeLabel(filters,time) {
  if(!filters?.period||!time)return '';
  if(filters.period==='all')return '全部日期';
  const {from,to}=dateRange(filters,Date.parse(time));
  return from && to ? from+' 至 '+to : '';
}
