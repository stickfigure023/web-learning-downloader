"""Durable per-run records shared by the extension and the local archive host."""
from datetime import timedelta
import json
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from uuid import uuid4

import web_learning as core


REPORT_STATES = {'done', 'error', 'login_required'}
SOURCE_PARAMETERS = {'wlkcid', 'wjid', 'kjxxid', 'zyid', 'id', 'sfgk'}


def limited_text(value, limit=600):
    return value[:limit] if isinstance(value, str) else ''


def source_link(value):
    try:
        url = urlsplit(limited_text(value, 2000))
        if url.scheme != 'https' or url.netloc != 'learn.tsinghua.edu.cn' or not url.path.startswith('/f/wlxt/'):
            return ''
        query = urlencode([(key,val) for key,val in parse_qsl(url.query) if key in SOURCE_PARAMETERS and len(val)<=120])
        return urlunsplit((url.scheme,url.netloc,url.path,query,''))
    except ValueError:
        return ''


def start(db, data):
    root = core.config(db)['root']
    now = core.now().isoformat()
    report_id = uuid4().hex
    options = {'mode':data.get('mode') if data.get('mode') in {'scan','classify'} else 'sync',
               'origin':data.get('origin') if data.get('origin') in {'agent','approval','button','retry'} else 'button',
               'courses':[limited_text(value,120) for value in data.get('courses',[])[:100]],
               'filter':core.preferences(data.get('filter',{}))}
    db.execute('INSERT INTO sync_reports VALUES(?,?,?,?,?,?,?,?)',
               (report_id,root,now,None,None,'running',json.dumps(options,ensure_ascii=False),'{}'))
    return report_id


def record(db, report_id, item, outcome):
    source = limited_text(item.get('source'),400)
    if not source or not db.execute('SELECT 1 FROM sync_reports WHERE id=? AND state=?',(report_id,'running')).fetchone():
        return
    value = {'source':source,'course_id':limited_text(item.get('course_id')),'course':limited_text(item.get('course_name')),'title':limited_text(item.get('title')),
             'kind':limited_text(item.get('kind')),'section':limited_text(item.get('section')),
             'published':limited_text(item.get('published')),'publisher':limited_text(item.get('publisher')),
             'date_label':limited_text(item.get('date_label')),'due':limited_text(item.get('due')),
             'original':limited_text(item.get('original')),'url':source_link(item.get('report_location') or item.get('location')),
             'bytes':item.get('bytes') or item.get('estimated_bytes')}
    if item.get('kind') in core.KINDS and isinstance(item.get('title'),str):
        value['category']=core.archive_role(item)
    if item.get('adapter')=='file' and item.get('origin_id'):
        parts=urlsplit(value['url'])
        if parts.netloc:
            query=parse_qsl(parts.query)
            query.append(('kjxxid',limited_text(item['origin_id'],120)))
            value['url']=parts._replace(query=urlencode(query)).geturl()
    previous=db.execute('SELECT value FROM sync_report_items WHERE report_id=? AND source=?',
                        (report_id,source)).fetchone()
    value['recorded_at']=core.now().isoformat()
    if previous:
        previous_value=json.loads(previous[0])
        value['planned_status']=previous_value.get('planned_status',previous_value['status'])
        value['planned_at']=previous_value.get('planned_at',previous_value['recorded_at'])
        if previous_value.get('previous_path'):
            value['previous_path']=previous_value['previous_path']
    value.update(outcome)
    db.execute('INSERT INTO sync_report_items VALUES(?,?,?) ON CONFLICT(report_id,source) DO UPDATE SET value=excluded.value',
               (report_id,source,json.dumps(value,ensure_ascii=False)))


def download_failure(db, report_id, source, error, stage):
    entry=db.execute('SELECT value FROM sync_report_items WHERE report_id=? AND source=?',(report_id,source)).fetchone()
    if entry:
        value=json.loads(entry[0])
        value['planned_status']=value['status']
        value['planned_at']=value['recorded_at']
        value['recorded_at']=core.now().isoformat()
        value.update(status='download_error',error=limited_text(error,1000))
        if stage in {'download','archive'}:
            value['failure_stage']=stage
        db.execute('UPDATE sync_report_items SET value=? WHERE report_id=? AND source=?',
                   (json.dumps(value,ensure_ascii=False),report_id,source))


def finish(db, report_id, data):
    state=data.get('state')
    if state not in REPORT_STATES:
        raise ValueError('同步报告状态无效')
    completion={'semester':limited_text(data.get('semester'),40),'error':limited_text(data.get('error'),1000),
                'warnings':[limited_text(value,600) for value in data.get('warnings',[])[:200]]}
    db.execute('UPDATE sync_reports SET finished_at=?,state=?,completion=? WHERE id=? AND state=?',
               (core.now().isoformat(),state,json.dumps(completion,ensure_ascii=False),report_id,'running'))


def page_offset(data):
    try:
        return max(0,min(int(data.get('offset',0)),1_000_000))
    except (ValueError,TypeError):
        raise ValueError('历史记录页码无效') from None


def header(row):
    result=dict(row)
    last=result.pop('last_update',None)
    if result['state']=='running' and (last or result['started_at']) < (core.now()-timedelta(minutes=10)).isoformat():
        result['state']='interrupted'
    result['options']=json.loads(result['options'])
    result.update(json.loads(result.pop('completion')))
    return result


def list_reports(db, data):
    rows=db.execute('''SELECT sync_reports.*, runs.updated AS last_update FROM sync_reports
                       LEFT JOIN runs ON runs.token=sync_reports.id
                       ORDER BY started_at DESC,sync_reports.rowid DESC LIMIT 26 OFFSET ?''',(page_offset(data),)).fetchall()
    return {'reports':[header(row) for row in rows[:25]],'more':len(rows)>25}


def read_report(db, data):
    report_id=data.get('id')
    row=db.execute('''SELECT sync_reports.*, runs.updated AS last_update FROM sync_reports
                      LEFT JOIN runs ON runs.token=sync_reports.id WHERE sync_reports.id=?''',(report_id,)).fetchone()
    if row is None:
        raise ValueError('没有这份同步报告')
    entries=db.execute('''SELECT value FROM sync_report_items WHERE report_id=? AND (
                       ?=0 OR json_extract(value,'$.status') NOT IN ('known','identical','excluded','outside_range','excluded_format')
                       OR json_extract(value,'$.unpacked_path') IS NOT NULL OR json_extract(value,'$.unpack_warning') IS NOT NULL)
                       ORDER BY rowid LIMIT 61 OFFSET ?''',
                       (report_id,data.get('focus') is True,page_offset(data))).fetchall()
    counts={key:count for key,count in db.execute('''SELECT json_extract(value,'$.status'), count(*)
                 FROM sync_report_items WHERE report_id=? GROUP BY 1''',(report_id,))}
    return {'report':header(row),'items':[json.loads(entry[0]) for entry in entries[:60]],
            'more':len(entries)>60,'counts':counts}


def retry_context(db,data):
    requested=data.get('sources')
    if not isinstance(requested,list) or not 1<=len(requested)<=100 or any(not isinstance(source,str) or not source for source in requested):
        raise ValueError('请勾选要重试的失败项')
    row=db.execute('SELECT root,options,finished_at FROM sync_reports WHERE id=?',(data.get('id'),)).fetchone()
    if row is None or not row['finished_at']:
        raise ValueError('同步完成后才能重试本批次的失败项')
    config=core.config(db)
    if not config.get('confirmed') or config['root']!=row['root']:
        raise ValueError('当前资料目录与报告不同，请先切回原来的资料目录')
    entries=[]
    for source in dict.fromkeys(requested):
        selection=db.execute('SELECT value FROM sync_report_items WHERE report_id=? AND source=?',
                             (data['id'],source)).fetchone()
        entry=json.loads(selection[0]) if selection else {}
        if entry.get('status')!='download_error':
            raise ValueError('重试选项仅接受该报告中的下载或归档失败项')
        course_id=entry.get('course_id') or source.split(':',1)[0]
        if course_id not in config['courses']:
            raise ValueError('有失败项的课程缺少当前归档规则')
        entries.append({'source':source,'course_id':course_id,'title':entry['title']})
    return {'root':config['root'],'items':entries,'filter':json.loads(row['options']).get('filter',{})}


def review(db, data):
    row = db.execute('UPDATE sync_reports SET reviewed_at=? WHERE id=? AND finished_at IS NOT NULL',
                     (core.now().isoformat() if data.get('reviewed') is True else None,data.get('id')))
    if not row.rowcount:
        raise ValueError('请等报告生成完成，再标记核对状态')
    return True
