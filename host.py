"""Native Messaging, MCP stdio and local acceptance-test entry points."""
from __future__ import annotations

import argparse
import base64
import json
from pathlib import Path
import re
import sqlite3
import struct
import sys
from datetime import datetime, timedelta
from uuid import uuid4

import web_learning as core
import sync_reports as reports

VERSION = '0.2.5'


def pick_folder():
    if sys.platform == 'darwin':
        import subprocess
        proc = subprocess.run(
            ['osascript', '-e', 'POSIX path of (choose folder with prompt "选择网络学堂资料根目录")'],
            capture_output=True, text=True, check=False,
        )
        if proc.returncode != 0:
            if '-128' in proc.stderr or 'User canceled' in proc.stderr:
                return None
            raise ValueError('无法打开 macOS 目录选择器，请直接输入本机目录路径')
        selected = proc.stdout.strip()
        return selected.rstrip('/') or '/' if selected else None
    if sys.platform != 'win32':
        raise ValueError('请直接输入本机目录路径')
    import ctypes as c
    from ctypes import wintypes as w

    class Browse(c.Structure):
        _fields_=[('hwndOwner',w.HWND),('pidlRoot',c.c_void_p),('pszDisplayName',w.LPWSTR),
                  ('lpszTitle',w.LPCWSTR),('ulFlags',w.UINT),('lpfn',c.c_void_p),
                  ('lParam',w.LPARAM),('iImage',c.c_int)]

    shell=c.windll.shell32
    ole=c.windll.ole32
    shell.SHBrowseForFolderW.argtypes=[c.POINTER(Browse)]
    shell.SHBrowseForFolderW.restype=c.c_void_p
    shell.SHGetPathFromIDListW.argtypes=[c.c_void_p,w.LPWSTR]
    shell.SHGetPathFromIDListW.restype=w.BOOL
    ole.CoTaskMemFree.argtypes=[c.c_void_p]
    ole.CoInitialize(None)
    try:
        buf=c.create_unicode_buffer(260)
        info=Browse(None,None,c.cast(buf,w.LPWSTR),'选择网络学堂资料根目录',0x0041,None,0,0)
        selected=shell.SHBrowseForFolderW(c.byref(info))
        if not selected:
            return None
        try:
            return buf.value if shell.SHGetPathFromIDListW(selected,buf) else None
        finally:
            ole.CoTaskMemFree(selected)
    finally:
        ole.CoUninitialize()


def filter_arguments(params):
    extra = set(params) - {'filter', 'courses', 'mode'}
    if extra:
        raise ValueError('仅支持课程、筛选条件和同步模式')
    filters = core.preferences(params.get('filter', {}))
    courses = params.get('courses', [])
    if not isinstance(courses,list) or not all(isinstance(s,str) and s.strip() for s in courses):
        raise ValueError('课程须用名称或编号指定')
    mode = params.get('mode','sync')
    if mode not in {'scan','sync'}:
        raise ValueError('模式仅支持 scan 和 sync')
    return {'filter':filters,'courses':courses,'mode':mode}


def running(db, token):
    value = core.config(db)
    if not value.get('confirmed'):
        raise ValueError('请先在扩展中选择资料目录并确认规则')
    root = str(core.chosen_root(value['root']))
    row = db.execute('SELECT token FROM runs WHERE root=?',(root,)).fetchone()
    if row is None or row['token']!=token:
        raise ValueError('本次同步已结束，或由另一个会话接管')
    db.execute('UPDATE runs SET updated=? WHERE root=?',(core.now().isoformat(),root))
    return root


def begin(db, report_id=None):
    value=core.config(db)
    if not value.get('confirmed'):
        raise ValueError('请先确认规则')
    root=str(core.chosen_root(value['root']))
    row=db.execute('SELECT updated FROM runs WHERE root=?',(root,)).fetchone()
    if row:
        if core.now()-datetime.fromisoformat(row['updated']) < timedelta(minutes=10):
            raise ValueError('该资料目录正在同步，请等待当前任务完成')
    if report_id and not db.execute('SELECT 1 FROM sync_reports WHERE id=? AND root=? AND state=?',
                                    (report_id,root,'running')).fetchone():
        raise ValueError('同步报告与当前归档目录不匹配')
    token=report_id or uuid4().hex
    db.execute('INSERT OR REPLACE INTO runs VALUES(?,?,?)',(root,token,core.now().isoformat()))
    return {'token':token}


def queue(db, params):
    value=core.config(db)
    if not value.get('confirmed'):
        raise ValueError('请先在 Chrome 扩展内完成首次目录确认')
    params=filter_arguments(params)
    task=uuid4().hex
    db.execute('INSERT INTO requests VALUES(?,?,?,?,?)',
               (task,json.dumps(params,ensure_ascii=False),'queued',None,core.now().isoformat()))
    return {'id':task,'status':'queued','hint':'已交给 Chrome 扩展。保持 Chrome 及网络学堂登录，稍后查询任务状态。'}


def request_status(db, task):
    row=db.execute('SELECT status,result,updated FROM requests WHERE id=?',(task,)).fetchone()
    if not row:
        raise ValueError('没有这个任务')
    return {'id':task,'status':row['status'],'updated':row['updated'],
            'result':json.loads(row['result']) if row['result'] else None}


def pending_item(db, source, require_agent=True):
    value=core.config(db)
    root=core.chosen_root(value['root'])
    row=db.execute('SELECT relative,item FROM pending WHERE root=? AND source=?',(str(root),source)).fetchone()
    if not row:
        raise ValueError('没有这个待分类文件')
    item=json.loads(row['item'])
    course=value['courses'].get(item['course_id'])
    if not course:
        raise ValueError('此资料的课程当前没有归档规则。')
    if require_agent and (not value.get('agent',False) or course.get('agent')=='off' or (
        course.get('agent','inherit')=='inherit' and not value.get('agent_default',True)
    )):
        raise ValueError('此课程未启用 Agent 分类')
    return root,course,item,core.safe_path(root,row['relative'])


def inspect_pending(db, source, pages=None):
    root,course,item,path=pending_item(db,source)
    pages=[1] if pages is None else pages
    if not isinstance(pages,list) or len(pages)>3 or any(type(i) is not int or i<1 for i in pages):
        raise ValueError('最多可读取三个明确指定的页码')
    cover=None
    if path.suffix.lower()=='.pdf':
        from pypdf import PdfReader
        doc=PdfReader(path)
        snippets=[{'page':i,'text':(doc.pages[i-1].extract_text() or '')[:4000]} for i in pages if i<=len(doc.pages)]
        if 1 in pages and not any(p['text'].strip() for p in snippets):
            resources=doc.pages[0].get('/Resources') or {}
            xobjects=resources.get('/XObject')
            if xobjects:
                for reference in xobjects.get_object().values():
                    image=reference.get_object()
                    if image.get('/Subtype')=='/Image' and image.get('/Filter')=='/DCTDecode':
                        raw=image.get_data()
                        if 500 < len(raw) <= 2_000_000 and raw.startswith(b'\xff\xd8\xff'):
                            cover=(raw,'image/jpeg')
                            break
        note='如返回空文本，PDF 可能是扫描件；可通过当前 Agent 客户端本地查看选定页面。'
    elif path.suffix.lower() in {'.md','.txt'}:
        with path.open(encoding='utf-8',errors='replace') as f:
            snippets=[{'page':1,'text':f.read(4000)}]
        note='文本节选。'
    elif path.suffix.lower() in {'.pptx','.docx'}:
        import xml.etree.ElementTree as ET
        import zipfile
        with zipfile.ZipFile(path) as archive:
            names=([f'ppt/slides/slide{i}.xml' for i in pages] if path.suffix.lower()=='.pptx' else ['word/document.xml'])
            snippets=[]
            for n in names:
                if n in archive.namelist() and archive.getinfo(n).file_size < 2_000_000:
                    xml=ET.fromstring(archive.read(n))
                    snippets.append({'part':n,'text':'\n'.join(e.text for e in xml.iter() if e.tag.endswith('}t') and e.text)[:4000]})
            if path.suffix.lower()=='.pptx' and 1 in pages and not any(p['text'].strip() for p in snippets):
                cover=pptx_cover(archive,ET)
        note='仅提取所选幻灯片或 Word 正文的文字节选。'
    else:
        snippets=[]
        note='请使用客户端在本机查阅这种格式。'
    result={'source':source,'file':path.relative_to(root).as_posix(),'title':item['title'],
            'course':course['name'],'snippets':snippets,'note':note,'local_path':str(path)}
    if cover:
        result['_cover']={'type':'image','data':base64.b64encode(cover[0]).decode('ascii'),'mimeType':cover[1]}
    return result


def pptx_cover(archive, xml):
    import posixpath
    name='ppt/slides/_rels/slide1.xml.rels'
    if name not in archive.namelist() or archive.getinfo(name).file_size>100_000:
        return None
    for relation in xml.fromstring(archive.read(name)):
        if not relation.get('Type','').endswith('/image') or relation.get('TargetMode')=='External':
            continue
        raw=relation.get('Target','')
        part=raw.lstrip('/') if raw.startswith('/') else posixpath.normpath('ppt/slides/'+raw)
        if not part.startswith('ppt/media/') or part not in archive.namelist() or archive.getinfo(part).file_size>2_000_000:
            continue
        data=archive.read(part)
        if data.startswith(b'\x89PNG\r\n\x1a\n'):
            return data,'image/png'
        if data.startswith(b'\xff\xd8\xff'):
            return data,'image/jpeg'
    return None


def classify(db, params, *, by_agent=True):
    source=params['source']
    root,course,item,old=pending_item(db,source,require_agent=by_agent)
    if not by_agent and params.get('root')!=str(root):
        raise ValueError('资料目录已变更，请重新读取待分类资料。')
    if params['kind'] not in core.KINDS-{'其他'}:
        raise ValueError('请指定明确的资料类型')
    if db.execute('SELECT 1 FROM runs WHERE root=?',(str(root),)).fetchone():
        raise ValueError('请在当前同步完成后再处理积压项')
    item['kind']=params['kind']
    if params.get('title'):
        item['title']=str(params['title'])[:260]
    actual=core.digest(old)
    prior=db.execute('SELECT 1 FROM history WHERE root=? AND source=? AND relative=? AND digest=?',
                     (str(root),source,old.relative_to(root).as_posix(),actual)).fetchone()
    if not prior:
        raise ValueError('待分类文件已被本地修改，请手动核对后再移动')
    directory,stem=core.rule_target(root,course,item,old.name)
    dest=core.version_target(directory/(stem+old.suffix),core.now().date().isoformat())
    core.safe_path(root,dest.relative_to(root).as_posix())
    core.commit_file(dest,original=old,expected=actual)
    relative=dest.relative_to(root).as_posix()
    try:
        report_id=reports.start(db,{'mode':'classify','origin':'agent' if by_agent else 'button','courses':[course['name']]})
        reports.record(db,report_id,item,{'status':'classified','path':relative,'previous_path':old.relative_to(root).as_posix()})
        reports.finish(db,report_id,{'state':'done','semester':core.config(db).get('semester')})
        db.execute('UPDATE history SET relative=?,item=? WHERE root=? AND source=? AND relative=? AND digest=?',
                   (relative,json.dumps(item,ensure_ascii=False),str(root),source,old.relative_to(root).as_posix(),actual))
        db.execute('DELETE FROM pending WHERE root=? AND source=?',(str(root),source))
        db.commit()
    except BaseException:
        dest.unlink()
        raise
    try:
        old.unlink()
    except OSError:
        return {'path':relative,'report_id':report_id,'warning':'已完成归档，待分类副本仍在原处'}
    return {'path':relative,'report_id':report_id}


def saved_rule(db, params):
    if params.get('confirm') is not True:
        raise ValueError('只有用户明确指定为长期规则时才保存')
    value=core.config(db)
    course=value['courses'][params['course_id']]
    kind=params['kind']
    course['rules'][kind]={'directory':params['directory'],'template':params['template']}
    core.approved(db,value)
    return course['rules'][kind]


def summary(db):
    value=core.config(db)
    recent=[dict(row) for row in db.execute('SELECT source,relative,item,saved_at FROM history WHERE root=? ORDER BY saved_at DESC LIMIT 70',(value['root'],))]
    return {'courses':value['courses'],'recent':[{**r,'item':json.loads(r['item'])} for r in recent],
            'recent_reports':reports.list_reports(db,{})['reports'][:5],
            'settings_confirmed':value['confirmed']}


def native_call(db, op, data):
    if op in {'arm','finish','claim','complete','plan','archive','classify','config_save','report_start','report_finish','report_failure','report_review'}:
        db.execute('BEGIN IMMEDIATE')
    if op=='host_info': return {'version':VERSION,'platform':sys.platform}
    if op=='pending_summary':
        setting=core.config(db)
        results=[]
        for row in db.execute('SELECT source,item FROM pending WHERE root=? ORDER BY rowid DESC LIMIT 30',(setting['root'],)):
            item=json.loads(row['item'])
            course=setting['courses'].get(item['course_id'])
            if not course:
                continue
            results.append({'source':row['source'],'title':item['title'],'original':item.get('original'),'course':course['name'],
                            'candidates':{kind:rule['directory'] for kind,rule in course['rules'].items() if kind in core.KINDS-{'其他'}}})
        return results
    if op=='manual_classify':
        db.execute('BEGIN IMMEDIATE')
        return classify(db,data,by_agent=False)
    if op=='config': return core.config(db)
    if op=='filter_defaults': return core.DEFAULTS
    if op=='filter_schema': return {'defaults':core.DEFAULTS,'kinds':sorted(core.FILTER_KINDS),
                                   'kind_groups':core.FILTER_GROUPS,'extensions':sorted(core.PDF_TYPES)}
    if op=='pick_folder': return pick_folder()
    if op=='infer': return core.infer(core.chosen_root(data['root']),data['courses'],db=db)
    if op=='config_save':
        active_since=(core.now()-timedelta(minutes=10)).isoformat()
        if db.execute('SELECT 1 FROM runs WHERE updated>? LIMIT 1',(active_since,)).fetchone():
            raise ValueError('同步正在进行，结束后即可保存归档规则。')
        return core.approved(db,data)
    if op=='arm': return begin(db,data.get('report_id'))
    if op=='report_start': return reports.start(db,data)
    if op=='report_finish': return reports.finish(db,data['id'],data)
    if op=='report_list': return reports.list_reports(db,data)
    if op=='report_get': return reports.read_report(db,data)
    if op=='report_retry_context': return reports.retry_context(db,data)
    if op=='report_review': return reports.review(db,data)
    if op=='report_failure':
        running(db,data['token'])
        return reports.download_failure(db,data['token'],data['source'],data.get('error'),data.get('stage'))
    if op=='plan':
        running(db,data['token'])
        if len(data['items'])>3000:
            raise ValueError('单次扫描超过 3000 条，请按课程分批')
        result=[]
        for item in data['items']:
            try:
                outcome=core.decide(db,item,data.get('filter'),data.get('approved',[]))
                if data.get('preview') and (outcome['status']=='download' or outcome['status'].endswith('_ask')):
                    config=core.config(db)
                    root=core.chosen_root(config['root'])
                    d, stem=core.rule_target(root,config['courses'][item['course_id']],item,item.get('original',''))
                    outcome['target_preview']=(d/(stem+item.get('ext',''))).relative_to(root).as_posix()
            except (ValueError,OSError,KeyError) as exc:
                outcome={'status':'item_error','error':str(exc)}
            # Keep the plan aligned with the request, even with an older extension.
            if outcome['status'] != 'outside_range':
                reports.record(db,data['token'],item,outcome)
            result.append(outcome)
        return result
    if op=='archive':
        running(db,data['token'])
        item=data['item']
        outcome=core.archive(db,item,data.get('path'),data.get('filter'),data.get('approved',[]))
        reports.record(db,data['token'],item,outcome)
        return outcome
    if op=='finish':
        root=running(db,data['token'])
        db.execute('DELETE FROM runs WHERE root=? AND token=?',(root,data['token']))
        return True
    if op=='claim':
        row=db.execute("SELECT id,params FROM requests WHERE status='queued' ORDER BY rowid LIMIT 1").fetchone()
        if row:
            db.execute("UPDATE requests SET status='running',updated=? WHERE id=?",(core.now().isoformat(),row['id']))
            return {'id':row['id'],'params':json.loads(row['params'])}
        return None
    if op=='complete':
        db.execute('UPDATE requests SET status=?,result=?,updated=? WHERE id=? AND status=?',
                   ('failed' if data.get('error') else 'done',json.dumps(data,ensure_ascii=False),core.now().isoformat(),data['id'],'running'))
        return True
    if op=='summary': return summary(db)
    raise ValueError('本地操作不存在')


PROPERTIES={
 'sync_courses': ('按已有设置扫描或同步课程，Chrome 领取任务后执行',{'courses':{'type':'array','items':{'type':'string'}},'mode':{'enum':['scan','sync']},'filter':{'type':'object'}},[]),
 'sync_status': ('查询本地同步任务结果',{'id':{'type':'string'}},['id']),
 'archive_status': ('查询最近归档和各课规则，或用报告编号查询一次归档的明细',{'report_id':{'type':'string'},'offset':{'type':'integer'}},[]),
 'pending_items': ('列出已启用 Agent 协助课程的待分类项目',{},[]),
 'inspect_pending': ('按需读取待分类附件的封面或指定关键页，仅限 Agent 协助开启范围',{'source':{'type':'string'},'pages':{'type':'array','items':{'type':'integer'}}},['source']),
 'classify_item': ('用课程现有规则移动指定待分类文件。仅影响该文件',{'source':{'type':'string'},'kind':{'enum':sorted(core.KINDS-{'其他'})},'title':{'type':'string'}},['source','kind']),
 'save_course_rule': ('仅在用户明确要求以后沿用时修改该课的一项规则',{'course_id':{'type':'string'},'kind':{'enum':sorted(core.KINDS)},'directory':{'type':'string'},'template':{'type':'string'},'confirm':{'type':'boolean'}},['course_id','kind','directory','template','confirm']),
}


def mcp_call(db,name,p):
    if name=='sync_courses': return queue(db,p)
    if name=='sync_status': return request_status(db,p['id'])
    if name=='archive_status':
        return reports.read_report(db,{'id':p['report_id'],'offset':p.get('offset',0)}) if p.get('report_id') else summary(db)
    if name=='pending_items':
        value=core.config(db)
        results=[]
        if value.get('agent',False):
            for row in db.execute('SELECT source,relative,item FROM pending WHERE root=?',(value['root'],)):
                try:
                    _,course,item,_=pending_item(db,row['source'])
                    results.append({'source':row['source'],'relative':row['relative'],'course':course['name'],'title':item['title']})
                except ValueError:
                    pass
        return results
    if name=='inspect_pending': return inspect_pending(db,p['source'],p.get('pages'))
    if name in {'classify_item','save_course_rule'}:
        db.execute('BEGIN IMMEDIATE')
        return classify(db,p) if name=='classify_item' else saved_rule(db,p)
    raise ValueError('未知 MCP 工具')


def send_native(obj):
    data=json.dumps(obj,ensure_ascii=False).encode('utf-8')
    if len(data)>1_000_000:
        data=b'{"ok":false,"error":"Response too large; split the request"}'
    stream=sys.stdout.buffer
    stream.write(struct.pack('<I',len(data))+data)
    stream.flush()


def native():
    stream=sys.stdin.buffer
    while header:=stream.read(4):
        if len(header)!=4:
            return
        length=struct.unpack('<I',header)[0]
        if length>8_000_000:
            return
        try:
            msg=json.loads(stream.read(length))
            with core.database() as db:
                result=native_call(db,msg['op'],msg.get('data',{}))
            send_native({'ok':True,'result':result})
        except Exception as exc:
            send_native({'ok':False,'error':str(exc)})


def mcp():
    # MCP stdio sends UTF-8 independently of the Windows console code page.
    for line in sys.stdin.buffer:
        try:
            request=json.loads(line)
        except ValueError:
            continue
        if 'id' not in request:
            continue
        response={'jsonrpc':'2.0','id':request['id']}
        params=request.get('params',{})
        method=request.get('method')
        try:
            if method=='initialize':
                result={'protocolVersion':params.get('protocolVersion','2024-11-05'),
                        'serverInfo':{'name':'web-learning-downloader','version':VERSION},'capabilities':{'tools':{}}}
            elif method=='ping': result={}
            elif method=='tools/list':
                result={'tools':[{'name':name,'description':desc,'inputSchema':{
                    'type':'object','properties':props,'required':required,'additionalProperties':False}}
                    for name,(desc,props,required) in PROPERTIES.items()]}
            elif method=='tools/call':
                try:
                    with core.database() as db:
                        data=mcp_call(db,params['name'],params.get('arguments',{}))
                    cover=data.pop('_cover',None) if isinstance(data,dict) else None
                    result={'content':[{'type':'text','text':json.dumps(data,ensure_ascii=False)}]}
                    if cover:
                        result['content'].append(cover)
                except Exception as error:
                    result={'isError':True,'content':[{'type':'text','text':str(error)}]}
            else:
                response['error']={'code':-32601,'message':'Method not found'}
                print(json.dumps(response),flush=True)
                continue
            response['result']=result
        except Exception as error:
            response['error']={'code':-32603,'message':str(error)}
        print(json.dumps(response,ensure_ascii=True),flush=True)


def main():
    # The browser passes its origin as the first argument to the native executable.
    args=sys.argv[1:]
    if not args or args[0].startswith('chrome-extension://'):
        native()
        return
    parser=argparse.ArgumentParser()
    parser.add_argument('--mcp',action='store_true')
    parser.add_argument('--cli',help='本地命令行操作：sync_courses、sync_status、archive_status、pending_items')
    parser.add_argument('--json',default='{}',help='命令行操作的 JSON 参数')
    parser.add_argument('--version',action='version',version=VERSION)
    parser.add_argument('--call',help='对安装验收执行一个 JSON 请求，例：{"op":"config"}')
    opt=parser.parse_args()
    if opt.mcp:
        mcp()
    elif opt.cli:
        if opt.cli not in {'sync_courses','sync_status','archive_status','pending_items'}:
            parser.error('未知命令行操作')
        try:
            params=json.loads(opt.json)
            with core.database() as db:
                result=mcp_call(db,opt.cli,params)
            print(json.dumps(result,ensure_ascii=True))
        except (ValueError,KeyError,TypeError,OSError) as error:
            parser.exit(1,f'{error}\n')
    elif opt.call:
        msg=json.loads(opt.call)
        with core.database() as db:
            print(json.dumps(native_call(db,msg['op'],msg.get('data',{})),ensure_ascii=True))
    else:
        parser.print_help()


if __name__=='__main__':
    main()
