"""Local rules and archive for the Web Learning Chrome extension."""
from __future__ import annotations

import calendar
from collections import Counter
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import tempfile
import unicodedata
from zipfile import BadZipFile, ZipFile


TZ = timezone(timedelta(hours=8))
APP = Path(os.environ.get('WEB_LEARNING_STATE', Path.home() / '.web-learning-downloader'))
KINDS = {'课件', '讲义', '题目', '答案', '公告附件', '录像', '其他'}
EXTRA_RULES = {'预习': '课件', '课堂笔记': '课件', '选做题': '题目', '选做题答案': '答案'}
RULES = KINDS | set(EXTRA_RULES)
FILTER_GROUPS = {kind: [f'普通{kind}', *(child for child,parent in EXTRA_RULES.items() if parent==kind)]
                 for kind in dict.fromkeys(EXTRA_RULES.values())}
FILTER_KINDS = RULES | {choices[0] for choices in FILTER_GROUPS.values()}
PDF_TYPES = {'.pdf', '.docx', '.pptx', '.doc', '.ppt', '.xlsx', '.xls', '.zip', '.rar', '.7z', '.md', '.txt', '.mp4', '.png', '.jpg', '.jpeg'}
DEFAULTS = {'period': 'month', 'kinds': sorted(KINDS - {'录像'}), 'extensions': [],
            'max_bytes': 100_000_000, 'oversize': 'ask', 'unknown_size': 'ask',
            'unknown_date': 'ask', 'exclude_exercises': True, 'exclude_replays': True,
            'missing': 'ask', 'uncertain': 'folder', 'rehash': False}
SKIPPED_DIRS = {'.git', '.obsidian', 'node_modules', '__pycache__', 'output', 'tmp', 'build'}
INVALID = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
SUBTYPES = {'题目': 'questions', '答案': 'answers', '提交': 'submit'}
LECTURE_FOLDER = re.compile(r'第\{(number_cn|number|number:02d)\}讲')
LESSON_FOLDER_NAME = re.compile(r'第([0-9]+|[零一二三四五六七八九十两]+)讲')
LECTURE_CONTENT_DIRS = {'课件', 'slides', 'lectures', '课堂内容', '上课讲的内容'}


def now():
    return datetime.now(TZ)


def digest(path):
    with path.open('rb') as stream:
        if hasattr(hashlib, 'file_digest'):
            return hashlib.file_digest(stream, 'sha256').hexdigest()
        hasher = hashlib.sha256()
        for chunk in iter(lambda: stream.read(65536), b''):
            hasher.update(chunk)
        return hasher.hexdigest()


def is_link(path):
    reparse = getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0)
    return path.is_symlink() or bool(reparse and (getattr(path.lstat(), 'st_file_attributes', 0) & reparse))


def component(value):
    if (not isinstance(value, str) or not value or value in {'.', '..'} or INVALID.search(value)
            or value[-1] in ' .' or re.match(r'^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)', value, re.I)):
        raise ValueError(f'无效的路径组成部分：{value!r}')
    return value


def safe_path(root, relative):
    # Rules use forward slashes on Windows and macOS. Check each component before joining.
    parts = relative.split('/') if relative else []
    path = root
    for part in parts:
        path /= component(part)
        if (path.exists() or path.is_symlink()) and is_link(path):
            raise ValueError(f'归档不穿过符号链接或目录联接：{path}')
    if not path.resolve().is_relative_to(root):
        raise ValueError('目标超出选定目录')
    return path


def chosen_root(value):
    value = Path(value).expanduser()
    if not value.is_absolute() or not value.is_dir() or is_link(value):
        raise ValueError('请选择已存在的本地资料目录')
    return value.resolve()


@contextmanager
def database():
    APP.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(APP / 'downloads.sqlite3', timeout=10)
    db.row_factory = sqlite3.Row
    try:
        db.executescript('''
            CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS history (
              root TEXT, source TEXT, revision TEXT, relative TEXT, digest TEXT, size INTEGER,
              item TEXT, saved_at TEXT, PRIMARY KEY(root,source,revision));
            CREATE TABLE IF NOT EXISTS requests (
              id TEXT PRIMARY KEY, params TEXT, status TEXT, result TEXT, updated TEXT);
            CREATE TABLE IF NOT EXISTS pending (
              root TEXT, source TEXT, relative TEXT, item TEXT,
              PRIMARY KEY(root,source));
            CREATE TABLE IF NOT EXISTS runs (root TEXT PRIMARY KEY, token TEXT, updated TEXT);
            CREATE TABLE IF NOT EXISTS sync_reports (
              id TEXT PRIMARY KEY, root TEXT, started_at TEXT, finished_at TEXT,
              reviewed_at TEXT, state TEXT, options TEXT, completion TEXT);
            CREATE TABLE IF NOT EXISTS sync_report_items (
              report_id TEXT, source TEXT, value TEXT, PRIMARY KEY(report_id,source));
        ''')
        with db:
            yield db
    finally:
        db.close()


def config(db):
    row = db.execute('SELECT value FROM settings WHERE id=1').fetchone()
    return json.loads(row[0]) if row else {'root': '', 'confirmed': False, 'agent': False,
                                          'defaults': DEFAULTS, 'courses': {}}


def preferences(raw):
    if not isinstance(raw, dict) or set(raw) - (set(DEFAULTS) | {'start', 'end'}):
        raise ValueError('筛选条件无效')
    if 'period' in raw and raw['period'] not in {'7', '14', '30', 'month', 'custom', 'all'}:
        raise ValueError('请选择有效的时间范围')
    for key in ('start', 'end'):
        if raw.get(key):
            date.fromisoformat(raw[key])
    if raw.get('period') == 'custom' and (not raw.get('start') or not raw.get('end') or raw['start'] > raw['end']):
        raise ValueError('自定义时间须提供正确的起止日期')
    if 'kinds' in raw and (not isinstance(raw['kinds'], list) or set(raw['kinds']) - FILTER_KINDS):
        raise ValueError('资料类型无效')
    if 'extensions' in raw and (not isinstance(raw['extensions'], list) or any(not re.fullmatch(r'\.[a-z0-9]+', x) for x in raw['extensions'])):
        raise ValueError('扩展名格式示例：.pdf')
    if 'max_bytes' in raw and (type(raw['max_bytes']) is not int or raw['max_bytes'] < 1):
        raise ValueError('文件大小上限须为正整数字节数')
    for key in ('exclude_exercises', 'exclude_replays', 'rehash'):
        if key in raw and type(raw[key]) is not bool:
            raise ValueError(f'{key} 须为布尔值')
    for key, options in {'oversize': {'ask', 'skip', 'allow'}, 'unknown_size': {'ask', 'skip', 'allow'},
                         'unknown_date': {'ask', 'skip', 'allow'}, 'missing': {'ask', 'skip', 'restore'},
                         'uncertain': {'folder', 'ask'}}.items():
        if key in raw and raw[key] not in options:
            raise ValueError(f'{key} 选项无效')
    return raw


def window(filters, today):
    period = filters['period']
    if period == 'custom':
        return date.fromisoformat(filters['start']), date.fromisoformat(filters['end'])
    if period == 'all':
        return date.min, today
    if period == 'month':
        previous = today.replace(day=1) - timedelta(days=1)
        first = previous.replace(day=min(today.day, calendar.monthrange(previous.year, previous.month)[1]))
        return first, today
    return today - timedelta(days=int(period) - 1), today


def valid_metadata(item):
    for k in ('course_id', 'course_name', 'source', 'title'):
        if not isinstance(item.get(k), str) or not item[k].strip() or len(item[k]) > 400:
            raise ValueError(f'附件元数据缺失或无效：{k}')
    if item.get('kind') not in KINDS:
        raise ValueError('附件类型无效')
    if item.get('bytes') is not None and (type(item['bytes']) is not int or item['bytes'] < 1):
        raise ValueError('附件大小无效')
    for key in ('published', 'updated', 'due'):
        if item.get(key):
            date.fromisoformat(item[key][:10])
    if item.get('estimated_bytes') is not None and (type(item['estimated_bytes']) is not int or item['estimated_bytes'] < 1):
        raise ValueError('附件估计大小无效')
    ext = item.get('ext', '').lower()
    if ext and ext not in PDF_TYPES:
        raise ValueError('不支持的附件格式')
    for key in ('course_id', 'source'):
        if re.search(r'[\x00-\x1f]', item[key]):
            raise ValueError('附件标识含控制字符')


def sanitize(value, fallback='未命名资料'):
    value = INVALID.sub(' ', str(value)).strip(' .')[:110].rstrip(' .')
    value = re.sub(r'\s+', ' ', value)
    try:
        return component(value)
    except ValueError:
        return fallback


def compare_name(value):
    s = unicodedata.normalize('NFKC', value).lower().replace('大学物理b', '大学物理')
    return re.sub(r'[\s()（）_-]+', '', s)


def read_tree(folder, max_depth=7):
    for base, dirs, files in os.walk(folder):
        path = Path(base)
        dirs[:] = sorted(d for d in dirs if not d.startswith('.') and d not in SKIPPED_DIRS
                         and len(path.relative_to(folder).parts) < max_depth and not is_link(path / d))
        for name in sorted(files):
            p = path / name
            if p.suffix.lower() in PDF_TYPES and not name.startswith(('.', '~$')) and not is_link(p) and p.is_file():
                yield p


def course_location(root, name, course_id, semester=''):
    if re.fullmatch(r'\d{4}-\d{4}[秋春夏]', semester):
        term_folder = safe_path(root, semester)
        if term_folder.is_dir():
            matches = [p for p in term_folder.iterdir() if p.is_dir() and not is_link(p)
                       and compare_name(p.name) == compare_name(name)]
            return f'{semester}/{matches[0].name if len(matches) == 1 else sanitize(name, "课程")}'
    candidates = [p for p in root.iterdir() if p.is_dir() and not is_link(p)
                  and compare_name(p.name) == compare_name(name)]
    if len(candidates) == 1:
        return candidates[0].name
    semesters = sorted((p for p in root.iterdir() if p.is_dir() and not is_link(p)
                        and re.fullmatch(r'\d{4}-\d{4}(?:秋|春|夏)', p.name)), reverse=True)
    year = re.match(r'\d{4}-\d{4}', course_id)
    candidates = [p for s in semesters if not year or s.name.startswith(year[0]) for p in s.iterdir()
                  if p.is_dir() and not is_link(p) and compare_name(p.name) == compare_name(name)]
    if len(candidates) == 1:
        return candidates[0].relative_to(root).as_posix()
    eligible = [s for s in semesters if not year or s.name.startswith(year[0])]
    return '/'.join([eligible[0].name, sanitize(name, '课程')]) if len(eligible) == 1 else sanitize(name, '课程')


def recorded_sample_roles(db, root, course_id):
    recorded = {}
    if db is None:
        return recorded
    rows = db.execute("SELECT size,digest,item FROM history WHERE root=? AND json_extract(item,'$.course_id')=?",
                      (str(root.resolve()),course_id))
    for size,sha,text in rows:
        item = json.loads(text)
        if item.get('kind') in KINDS:
            category = item.get('category') or archive_role(item)
            if category in RULES:
                recorded.setdefault(size,{}).setdefault(sha,set()).add(category)
    return recorded


def local_sample_role(path, parts, recorded):
    if recorded:
        try:
            matching_size = recorded.get(path.stat().st_size)
            if matching_size and len(roles := matching_size.get(digest(path),set()))==1:
                return next(iter(roles))
        except OSError:
            pass  # Names and folders still provide evidence when a file cannot be read.
    stem = path.stem
    if '附加题与答案' in parts:
        return '选做题答案' if stem.endswith(('-答案','解答')) else '选做题'
    if parts & {'answers','答案'}:
        return '答案'
    if parts & {'questions','题目'}:
        return '题目'
    if '预习' in parts:
        return '预习'
    if parts & {'课堂笔记','笔记'}:
        return '课堂笔记'
    if '讲义' in parts:
        return '讲义'
    if parts & LECTURE_CONTENT_DIRS:
        return '课件'
    if stem.endswith('-题目'):
        return '题目'
    if stem.endswith(('-答案','解答')):
        return '答案'
    return None


def infer(root, courses, db=None):
    rules = {}
    for course in courses:
        key, name = course['id'], course['name']
        explicit = 'relative' in course
        relative = course['relative'] if explicit else course_location(root, name, key, course.get('semester', ''))
        if not isinstance(relative, str):
            raise ValueError('课程目录须是相对于资料根目录的路径')
        folder = safe_path(root, relative)
        if explicit and not folder.is_dir():
            raise ValueError('指定的课程文件夹不存在，无法读取命名样例')
        counters = {k: Counter() for k in RULES}
        samples = {k: Counter() for k in RULES}
        observed = {k: [] for k in RULES}
        recorded = recorded_sample_roles(db,root,key) if folder.is_dir() else {}
        for path in read_tree(folder) if folder.is_dir() else []:
            relative_parent = path.parent.relative_to(folder)
            parts = {part.casefold() for part in relative_parent.parts}
            if parts & {'习题课', '待分类', 'submit', '作业提交与批改'}:
                continue
            kind = local_sample_role(path,parts,recorded)
            if not kind:
                continue
            if (kind=='课件' and LESSON_FOLDER_NAME.fullmatch(relative_parent.name)
                    and relative_parent.parent.name.casefold() in LECTURE_CONTENT_DIRS):
                relative_parent = relative_parent.parent
            dest = relative_parent.as_posix() if relative_parent.parts else ''
            stem = path.stem
            if kind in {'课件','预习','课堂笔记','讲义'}:
                stem = re.sub(r'-(?:答案|题目|提交)$','',stem)
            counters[kind][dest] += 1
            fmt = naming_pattern(stem, EXTRA_RULES.get(kind,kind))
            if fmt:
                samples[kind][(dest, fmt)] += 1
            if len(observed[kind]) < 4:
                observed[kind].append(path.relative_to(folder).as_posix())
        default_dirs = {'课件': '课件', '讲义': '讲义', '题目': '作业', '答案': '作业',
                        '公告附件': '公告附件', '录像': '录像', '其他': '待分类',
                        '预习':'课件','课堂笔记':'课件','选做题':'作业','选做题答案':'作业'}
        output = {}
        for k in sorted(RULES):
            likely = counters[k].most_common(2)
            dest = likely[0][0] if likely and (len(likely) == 1 or likely[0][1] > likely[1][1]) else default_dirs[k]
            parent_kind=EXTRA_RULES.get(k,k)
            if parent_kind in SUBTYPES and dest == '作业' and folder.is_dir() and (folder / '作业' / SUBTYPES[parent_kind]).is_dir():
                dest += '/' + SUBTYPES[parent_kind]
            patterns = Counter({f: n for (d, f), n in samples[k].items() if d == dest}).most_common(2)
            template = patterns[0][0] if patterns and patterns[0][1] >= 2 and (len(patterns) == 1 or patterns[0][1] > patterns[1][1]) else ('{title}-'+parent_kind if parent_kind in {'题目', '答案'} else '{title}')
            output[k] = {'directory': dest, 'template': template, 'examples': observed[k]}
        if folder.is_dir() and not observed['课件']:
            lecture_rule = infer_lecture_folders(folder)
            if lecture_rule:
                output['课件'] = lecture_rule
        assignment_dir = safe_path(root, '/'.join(p for p in (relative,output['题目']['directory']) if p))
        unpack_zip = assignment_dir.is_dir() and sum(
            1 for path in assignment_dir.iterdir() if path.is_dir() and not is_link(path) and assignment_id(path.name)
        ) >= 2
        rules[key] = {'name': name, 'relative': relative, 'local_exists': folder.is_dir(),
                      'rules': output, 'agent': 'inherit', 'filters': {}, 'unpack_zip': unpack_zip}
    return rules


def infer_lecture_folders(folder):
    candidates = {}
    for child in sorted(folder.iterdir()):
        if not child.is_dir() or is_link(child):
            continue
        match = LESSON_FOLDER_NAME.fullmatch(child.name)
        if not match:
            continue
        digits = match[1]
        number = chinese_number(digits)
        if number is None:
            continue
        field = 'number:02d' if re.fullmatch(r'0[0-9]',digits) else 'number' if digits.isdigit() else 'number_cn'
        candidates.setdefault(field,{})[number] = child.name+'/'
    # From 第10讲 onward, padded and plain Arabic numbers have the same spelling.
    if 'number:02d' in candidates and 'number' in candidates and min(candidates['number'])>=10:
        candidates['number:02d'].update(candidates.pop('number'))
    ranked = sorted(candidates.items(),key=lambda group:len(group[1]),reverse=True)
    if (not ranked or len(ranked[0][1])<2
            or (len(ranked)>1 and len(ranked[0][1])==len(ranked[1][1]))):
        return None
    field,examples = ranked[0]
    return {'directory':f'第{{{field}}}讲','template':'{title}','examples':list(examples.values())[:4]}


def naming_pattern(stem, kind):
    stem = re.sub(r'（\d{4}-\d{2}-\d{2}版(?:-\d+)?）', '', stem)
    if re.match(r'^\d{2}_\d{2}-\d{2}_', stem):
        return '{number:02d}_{lesson_md}_{topic}'
    if re.fullmatch(r'\d{2}_.+', stem) and kind in {'课件','讲义'}:
        return '{number:02d}_{topic}'
    if re.match(r'^第\d+周作业(?:与提示)?-题目$', stem):
        return '第{number}周作业{hint}-题目'
    if re.fullmatch(r'第\d+次课', stem):
        return '第{number}次课'
    if re.fullmatch(r'第\d+讲', stem):
        return '第{number}讲'
    if re.fullmatch(r'第[一二三四五六七八九十]+讲\d{4}', stem):
        return '第{number_cn}讲{year}'
    match = re.fullmatch(r'(lecture|ode-homework-|homework|数分作业|作业)(\d+)(-题目|-答案)?', stem, re.I)
    if match:
        fmt = '{number:02d}' if match[2].startswith('0') else '{number}'
        return match[1] + fmt + (match[3] or '')
    return '{title}-'+kind if kind in {'题目', '答案'} else None


def chinese_number(s):
    if s.isdigit():
        return int(s)
    digits = {c:i for i,c in enumerate('零一二三四五六七八九')}
    digits['两'] = 2
    if '十' in s:
        left, right = s.split('十',1)
        return digits.get(left, 1) * 10 + digits.get(right, 0)
    return digits.get(s)


def number_cn(n):
    chars = '零一二三四五六七八九'
    if n is None or not 0 <= n < 100:
        return str(n or '')
    if n < 10:
        return chars[n]
    return (chars[n//10] if n >= 20 else '') + '十' + (chars[n%10] if n%10 else '')


def fields(item, original=''):
    title = item['title'].strip()
    title = re.sub(r'\.(pdf|pptx?|docx?|zip|md)$','',title,flags=re.I)
    title = re.sub(r'[- ]*(答案|解答|题目|提交)$','',title).strip()
    fields = {'title': sanitize(title), 'topic': sanitize(title), 'number': None, 'number_cn': '',
              'hint': '与提示' if '提示' in title or item.get('has_hints') else '', 'lesson_md': '',
              'year': (item.get('published') or '')[:4]}
    lesson = re.match(r'^(\d{2})_(\d{2}-\d{2})_(.+)$', Path(original).stem)
    if lesson:
        fields.update(number=int(lesson[1]), lesson_md=lesson[2], topic=sanitize(lesson[3]))
    else:
        numbered_topic = re.fullmatch(r'(\d{2})_(.+)', Path(original).stem) or re.fullmatch(r'(\d{2})_(.+)', title)
        if numbered_topic:
            fields.update(number=int(numbered_topic[1]), topic=sanitize(numbered_topic[2]))
        match = None if numbered_topic else (re.search(r'第([\d零一二三四五六七八九十两]+)(?:次|周|讲|课)', title)
                 or re.search(r'(?:作业|lecture|homework[- ]?)(\d+)', title,re.I))
        if match:
            fields['number'] = chinese_number(match[1])
            topic = title[match.end():].strip(' ：:-_')
            if topic:
                fields['topic'] = sanitize(topic)
    fields['number_cn'] = number_cn(fields['number'])
    return fields


TEMPLATE = re.compile(r'\{(title|topic|number|number_cn|hint|lesson_md|year)(?::(02d))?\}')


def verify_rule(root, course, kind, rule):
    if not isinstance(rule, dict) or not set(rule) <= {'directory','template','examples'}:
        raise ValueError('归档规则格式无效')
    if kind not in RULES:
        raise ValueError('未知的资料类型')
    directory = rule['directory']
    parent,_,name = directory.rpartition('/')
    if LECTURE_FOLDER.fullmatch(name):
        directory = '/'.join(p for p in (parent,'第1讲') if p)
    safe_path(root, '/'.join(p for p in (course,directory) if p))
    template = rule['template']
    rest = TEMPLATE.sub('x', template)
    if '{' in rest or '}' in rest:
        raise ValueError('文件名模板只能使用 {title}、{topic}、{number}、{number_cn}、{number:02d}、{hint}、{lesson_md}、{year}')
    if any(formatting and field!='number' for field,formatting in TEMPLATE.findall(template)):
        raise ValueError('补零格式只支持 {number:02d}')
    component(rest)


def approved(db, value):
    root = chosen_root(value['root'])
    if value.get('confirmed') is not True:
        raise ValueError('先确认归档规则')
    if not isinstance(value.get('courses'), dict):
        raise ValueError('课程配置格式无效')
    paths = {}
    for course in value['courses'].values():
        path = safe_path(root, course['relative'])
        if course.get('enabled') is not False:
            folded = Path(str(path).casefold())
            for other, name in paths.items():
                if folded.is_relative_to(other) or other.is_relative_to(folded):
                    raise ValueError(f'「{course["name"]}」与「{name}」的归档目录相同或互相包含，请更正路径或停用其中一门课。')
            paths[folded] = course['name']
        if type(course.get('unpack_zip', False)) is not bool:
            raise ValueError('作业 ZIP 解压设置须为布尔值')
        if course.get('agent','inherit') not in {'inherit','on','off'}:
            raise ValueError('课程 Agent 设置无效')
        preferences(course.get('filters',{}))
        for k, rule in course['rules'].items():
            verify_rule(root, course['relative'], k, rule)
    preferences(value.get('defaults',{}))
    value['root'] = str(root)
    db.execute('INSERT OR REPLACE INTO settings VALUES(1,?)',(json.dumps(value,ensure_ascii=False),))
    return value


def archive_role(item, original=''):
    kind=item['kind']
    original=original or item.get('original') or ''
    joined=' '.join((item['title'],item.get('section') or '',original))
    if kind in {'题目','答案'} and re.search(r'选做题|附加题|[（(]\s*选做\s*[）)]',joined):
        return '选做题答案' if kind=='答案' else '选做题'
    if kind=='课件':
        if '预习' in joined:
            return '预习'
        if '笔记' in joined:
            return '课堂笔记'
    return kind


def selected_role(kind, role, filters):
    return kind in filters or role in filters or (role==kind and f'普通{kind}' in filters)


def rule_target(root, course, item, original=''):
    if item['kind'] == '其他':
        return safe_path(root, course['relative']+'/待分类'), sanitize(Path(original).stem or item['title'])
    kind=item['kind']
    role=archive_role(item,original)
    rule = course['rules'].get(role,course['rules'].get(kind,{'directory': '资料', 'template': '{title}'}))
    verify_rule(root,course['relative'],role,rule)
    f = fields(item, original)
    template = rule['template']
    needed = {x[0] for x in TEMPLATE.findall(template)} - {'hint'}
    if any(f[n] in ('', None) for n in needed):
        template = '{title}'
    stem = TEMPLATE.sub(lambda match: format(f[match[1]], match[2] or ''),template)
    kind = item['kind']
    if kind in {'题目','答案'}:
        stem = re.sub(r'[- ]*(题目|答案|解答|提交)$','',stem).strip()+'-'+kind
    directory = rule['directory']
    parent,_,name = directory.rpartition('/')
    match = LECTURE_FOLDER.fullmatch(name)
    if match:
        if f['number'] is None:
            directory = parent or '课件'
        else:
            field,_,formatting=match[1].partition(':')
            number=format(f[field],formatting)
            directory='/'.join(p for p in (parent,f'第{number}讲') if p)
    relative = '/'.join(p for p in (course['relative'],directory) if p)
    return safe_path(root,relative), sanitize(stem)


def revision(item):
    return json.dumps([item.get(k) for k in ('updated','published','bytes','title','ext','body_digest')],ensure_ascii=False)


def relink_course(db, root, conf, course_id):
    course = conf['courses'][course_id]
    old = safe_path(root,course['relative'])
    if old.is_dir():
        return True
    rows = db.execute('SELECT relative,digest,size,item FROM history WHERE root=?',(str(root),)).fetchall()
    tracked = [row for row in rows if json.loads(row['item']).get('course_id')==course_id]
    if not tracked:
        return True
    prefixes = Counter()
    present = list(read_tree(root))
    for row in tracked:
        old_file=safe_path(root,row['relative'])
        if not old_file.is_relative_to(old):
            continue
        tail=old_file.relative_to(old).parts
        for p in present:
            # A renamed course can be identified when the interior path and content survive.
            if p.parts[-len(tail):]==tail and p.stat().st_size==row['size'] and digest(p)==row['digest']:
                prefix=p.parents[len(tail)-1]
                if prefix!=root and prefix.is_relative_to(root):
                    prefixes[prefix.relative_to(root).as_posix()]+=1
    if len(prefixes)!=1:
        return False
    new=next(iter(prefixes))
    if any(k!=course_id and v['relative']==new for k,v in conf['courses'].items()):
        return False
    course['relative']=new
    db.execute('UPDATE settings SET value=? WHERE id=1',(json.dumps(conf,ensure_ascii=False),))
    return True


def lookup(db, root, item, filt, previous):
    if not previous:
        local = config(db)['courses'][item['course_id']]
        directory, stem = rule_target(root,local,item,item.get('original',''))
        ext = item.get('ext','').lower()
        candidate = directory / (stem + ext)
        if not filt.get('rehash') and item.get('bytes') and candidate.is_file() and not is_link(candidate) and candidate.stat().st_size == item['bytes']:
            return {'status':'verify_candidate','path':candidate.relative_to(root).as_posix()}
        return {'status':'download'}
    target = safe_path(root,previous['relative'])
    if target.is_file():
        same = target.stat().st_size == previous['size'] and digest(target) == previous['digest']
        return {'status': ('download' if filt['rehash'] else 'known') if same else 'local_edit',
                'path':previous['relative']}
    course = config(db)['courses'][item['course_id']]
    location = safe_path(root,course['relative'])
    matches = []
    for p in read_tree(location):
        if p.stat().st_size == previous['size'] and digest(p) == previous['digest']:
            matches.append(p.relative_to(root).as_posix())
            if len(matches)==2:
                return {'status':'local_conflict','previous_path':previous['relative'],
                        'error':f'课程目录中有多份相同内容：{"、".join(matches)}。请核对后重新检查。'}
    if matches:
        relative = matches[0]
        db.execute('UPDATE history SET relative=? WHERE root=? AND source=? AND revision=?',
                   (relative,str(root),item['source'],revision(item)))
        db.execute('UPDATE pending SET relative=? WHERE root=? AND source=?',
                   (relative,str(root),item['source']))
        return {'status':'download' if filt['rehash'] else 'relinked','path':relative,'previous_path':previous['relative']}
    return {'status':'download' if filt['missing']=='restore' else 'missing_'+filt['missing']}


def decide(db, item, options=None, approved_items=(), today=None):
    valid_metadata(item)
    value = config(db)
    if not value.get('confirmed'):
        raise ValueError('先确认首次归档规则')
    course = value['courses'].get(item['course_id'])
    if not course:
        return {'status':'course_unconfirmed'}
    if course.get('enabled') is False:
        return {'status':'course_disabled'}
    filt = DEFAULTS | value.get('defaults',{}) | course.get('filters',{}) | preferences(options or {})
    # A time limit also applies to known files, retries and previously approved items.
    # Check it before touching the archive, including directory recovery and hashing.
    dates = [date.fromisoformat(item[k][:10]) for k in ('published','updated') if item.get(k)]
    first,last = window(filt,today or now().date())
    if dates and not first <= max(dates) <= last:
        return {'status':'outside_range'}
    if not dates and item['kind']=='题目' and item.get('due') and date.fromisoformat(item['due'][:10])<first:
        return {'status':'outside_range','date_reason':'deadline_before_window'}
    title = ' '.join((item['title'],item.get('section','')))
    if (filt['exclude_exercises'] and '习题课' in title) or (filt['exclude_replays'] and re.search(r'课堂回放|课程回放|课堂录像|课程录像|录屏|回放',title)):
        return {'status':'excluded'}
    if filt['extensions'] and item.get('ext','') and item['ext'].lower() not in filt['extensions']:
        return {'status':'excluded'}
    if not dates and filt['unknown_date']=='skip':
        return {'status':'date_skip'}
    root = chosen_root(value['root'])
    previous = db.execute('SELECT * FROM history WHERE root=? AND source=? AND revision=?',
                         (str(root),item['source'],revision(item))).fetchone()
    original = json.loads(previous['item']).get('original','') if previous else ''
    category = archive_role(item,original)
    if not selected_role(item['kind'],category,filt['kinds']):
        return {'status':'excluded','category':category}
    if not relink_course(db,root,value,item['course_id']):
        return {'status':'course_path_missing','path':course['relative']}
    result = lookup(db,root,item,filt,previous)|{'category':category}
    if result['status']=='missing_ask' and item['source'] in approved_items:
        result={'status':'download','category':category}
    if result['status'] not in {'download','verify_candidate'}:
        return result
    if item['source'] in approved_items:
        return result
    if not dates and filt['unknown_date'] != 'allow':
        return {'status':'date_'+filt['unknown_date']}
    size = item.get('bytes') or item.get('estimated_bytes')
    if size and size > filt['max_bytes'] and filt['oversize'] != 'allow':
        return {'status':'size_'+filt['oversize']}
    if not size and not item.get('body') and filt['unknown_size'] != 'allow':
        return {'status':'unknown_size_'+filt['unknown_size']}
    if item['kind']=='其他' and filt['uncertain']=='ask':
        return {'status':'classification_ask'}
    return result


def version_target(path, label):
    if not path.exists() and not path.is_symlink():
        return path
    suffix = re.search(r'-(题目|答案|提交)$',path.stem)
    base, ending = (path.stem[:suffix.start()],suffix[0]) if suffix else (path.stem,'')
    for i in range(1,10000):
        serial = f'-{i}' if i>1 else ''
        dest = path.with_name(f'{base}（{label}版{serial}）{ending}{path.suffix}')
        if not dest.exists() and not dest.is_symlink():
            return dest
    raise ValueError('同名版本过多')


def commit_file(target, data=None, *, original=None, expected=None):
    target.parent.mkdir(parents=True,exist_ok=True)
    fd,name=tempfile.mkstemp(prefix='.learn-',suffix='.part',dir=target.parent)
    temp=Path(name)
    try:
        with os.fdopen(fd,'wb') as output:
            if original is None:
                output.write(data)
            else:
                with original.open('rb') as source:
                    import shutil
                    shutil.copyfileobj(source,output,length=1024*1024)
            output.flush()
            os.fsync(output.fileno())
        if expected is not None and digest(temp)!=expected:
            raise ValueError('复制过程中来源内容发生变化')
        if os.name=='nt':
            temp.rename(target)
        else:
            os.link(temp,target)
    finally:
        temp.unlink(missing_ok=True)


def checked_download(path, item, cap=100_000_000):
    path = Path(path)
    if not path.is_absolute() or not path.is_file() or is_link(path):
        raise ValueError('未找到完成的下载文件')
    size = path.stat().st_size
    if not 0 < size <= cap or (item.get('bytes') is not None and size != item['bytes']):
        raise ValueError('下载文件为空、超限或与页面字节数不符')
    ext = path.suffix.lower()
    if ext not in PDF_TYPES or item.get('ext') and ext != item['ext'].lower():
        raise ValueError('下载文件格式与资料不符')
    with path.open('rb') as stream:
        start=stream.read(1024)
    if start.lstrip().lower().startswith((b'<html',b'<!doctype html')):
        raise ValueError('收到登录页或文件仍在变化')
    if ext=='.pdf' and b'%PDF-' not in start:
        raise ValueError('下载内容不是 PDF')
    if ext in {'.docx','.pptx','.xlsx','.zip'} and not start.startswith(b'PK'):
        raise ValueError('下载内容不是预期的压缩格式文件')
    return path, ext, size, digest(path)


def cover_has_hints(path):
    try:
        from pypdf import PdfReader
        with path.open('rb') as stream:
            page=PdfReader(stream).pages[0]
            return bool(re.search(r'提\s*示', unicodedata.normalize('NFKC',page.extract_text() or '')))
    except Exception:
        # A scanned or damaged cover uses the original title and configured fallback.
        return False


def assignment_id(name):
    text = unicodedata.normalize('NFKC',name).strip().casefold()
    english = re.match(r'^(hw[ _-]*x|hw|homework|assignment|job|lab|project)[ _-]*(\d+)(?![a-z0-9])',text)
    if english:
        prefix,number = english.groups()
        prefix = {'homework':'hw','assignment':'hw','job':'hw'}.get(prefix,re.sub(r'[ _-]','',prefix))
        return f'{prefix}{int(number)}'
    chinese = re.search(r'^(?:第?([\d一二三四五六七八九十]+)(?:次|周)?小?作业|小?作业[ _-]*([\d一二三四五六七八九十]+))',text)
    if chinese:
        number = chinese_number(chinese[1] or chinese[2])
        return f'hw{number}' if number is not None else ''
    return 'project' if text=='project' or re.match(r'^(?:project[ _-]|(?:课程)?大作业)',text) else ''


def unpack_assignment(root, directory, source, title, original, version):
    with ZipFile(source) as archive:
        entries = archive.infolist()
        if not entries or len(entries)>5000 or sum(e.file_size for e in entries)>500_000_000:
            raise ValueError('ZIP 的解压体积或文件数超出限制')
        names = []
        seen = set()
        for entry in entries:
            raw = entry.orig_filename.replace('\\','/')
            raw_parts = raw.removesuffix('/').split('/')
            if raw_parts and (raw_parts[0] == '__MACOSX' or raw_parts[-1] == '.DS_Store'):
                continue
            parts = tuple(component(piece) for piece in raw_parts)
            folded = tuple(piece.casefold() for piece in parts)
            mode = stat.S_IFMT(entry.external_attr >> 16)
            if folded in seen or mode not in (0,stat.S_IFREG,stat.S_IFDIR) or entry.flag_bits & 1:
                raise ValueError('ZIP 含重名、链接、特殊文件或加密条目')
            seen.add(folded)
            names.append((entry,parts))
        files = [(entry,parts) for entry,parts in names if not entry.is_dir()]
        if not files:
            raise ValueError('ZIP 没有可归档文件')
        folders = {parts[0] for _,parts in files}
        outer = next(iter(folders)) if len(folders)==1 else ''
        wrapped = bool(outer and all(len(parts)>1 and parts[0]==outer for _,parts in files))
        hints = [Path(original).stem,title,outer if wrapped else '']
        ids = {key for hint in hints if (key:=assignment_id(hint))}
        if len(ids)!=1:
            raise ValueError('作业包的编号不明确或相互冲突，请手动指定归档')
        key = ids.pop()
        local = sorted((p for p in directory.iterdir() if p.is_dir() and not is_link(p)
                        and assignment_id(p.name)==key),key=lambda p: ('_original' not in p.name.casefold(), p.name.casefold()))
        submitted = re.compile(r'finished|submitted|completed|提交|已完成',re.I)
        candidates = [p for p in local if not submitted.search(p.name)]
        strip_wrapper = wrapped and assignment_id(outer)==key
        with tempfile.TemporaryDirectory(prefix='.learn-unpack-',dir=directory) as temp:
            payload = Path(temp)/'content'
            payload.mkdir()
            for entry,parts in names:
                relative = parts[1:] if strip_wrapper and parts[0]==outer else parts
                if not relative:
                    continue
                output = safe_path(payload,'/'.join(relative))
                if entry.is_dir():
                    output.mkdir(parents=True,exist_ok=True)
                else:
                    output.parent.mkdir(parents=True,exist_ok=True)
                    import shutil
                    with archive.open(entry) as stream, output.open('xb') as dest:
                        shutil.copyfileobj(stream,dest,length=1024*1024)
            signature = [(p.relative_to(payload).as_posix(),p.stat().st_size,digest(p))
                         for p in payload.rglob('*') if p.is_file()]
            for candidate in candidates:
                locations = [candidate]
                if strip_wrapper:
                    locations.append(safe_path(candidate,outer))
                for location in locations:
                    if all((p:=safe_path(location,relative)).is_file() and p.stat().st_size==size and digest(p)==sha
                           for relative,size,sha in signature):
                        return {'unpacked_path':candidate.relative_to(root).as_posix(),'unpacked_reused':True}
            stem = key.upper() if key.startswith('hw') else ('Project'+key[7:] if key.startswith('project') else key)
            if local:
                base = re.split(r'_(?:original|finished|submitted|completed)\b',local[0].name,flags=re.I)[0]
                stem = sanitize(base)+'_original'
            target = version_target(safe_path(root,(directory/stem).relative_to(root).as_posix()),version)
            payload.rename(target)
            return {'unpacked_path':target.relative_to(root).as_posix(),'unpacked_reused':False}


def archive(db, item, download=None, opts=None, allow=()):
    outcome = decide(db,item,opts,allow)
    if outcome['status'] not in {'download','verify_candidate'}:
        return outcome
    conf=config(db)
    root=chosen_root(conf['root'])
    course=conf['courses'][item['course_id']]
    previous=db.execute('SELECT relative,digest FROM history WHERE root=? AND source=? ORDER BY saved_at DESC,rowid DESC LIMIT 1',
                        (str(root),item['source'])).fetchone()
    filt=DEFAULTS|conf.get('defaults',{})|course.get('filters',{})|(opts or {})
    declared = item.get('bytes') or item.get('estimated_bytes') or 0
    cap = max(filt['max_bytes'], declared + 1024) if item['source'] in allow or filt['oversize']=='allow' else filt['max_bytes']
    download_path=None
    if item.get('body') and not download:
        body=item['body']
        if len(body)>500_000 or hashlib.sha256(body.encode()).hexdigest()!=item.get('body_digest'):
            raise ValueError('题面长度或校验值异常')
        values=[item['title'],f"课程：{item['course_name']}",f"发布时间或生效日期：{item.get('published') or '未显示'}",f"截止日期：{item.get('due') or '未显示'}",body]
        data='\n\n'.join(values).encode('utf-8')
        ext, original='.md',''
        size,sha=len(data),hashlib.sha256(data).hexdigest()
    else:
        data=None
        download_path,ext,size,sha=checked_download(download,item,cap)
        original=download_path.name
        if filt['extensions'] and ext not in filt['extensions']:
            return {'status':'excluded_format','format':ext}
    category=archive_role(item,original)
    if not selected_role(item['kind'],category,filt['kinds']):
        return {'status':'excluded_after_download','category':category,'original':original}
    location=safe_path(root,course['relative'])
    same=next((p for p in read_tree(location) if p.stat().st_size==size and digest(p)==sha),None) if location.is_dir() else None
    if same:
        target,status=same,'identical'
    else:
        naming=item
        if (item['kind']=='题目' and ext=='.pdf' and download_path and size<=8_000_000
                and any('{hint}' in r['template'] for r in course['rules'].values())):
            naming=item|{'has_hints':cover_has_hints(download_path)}
        directory,stem=rule_target(root,course,naming,original)
        target=version_target(directory/(stem+ext),(item.get('updated') or item.get('published') or now().date().isoformat())[:10])
        safe_path(root,target.relative_to(root).as_posix())
        commit_file(target,data,original=download_path,expected=sha)
        status='archived'
    relative=target.relative_to(root).as_posix()
    metadata={k:v for k,v in item.items() if k not in {'body','download_url','href','location','report_location'}}
    metadata['original']=original or item.get('original') or '网页正文'
    metadata['category']=category
    unpacked={}
    if ext=='.zip' and item['kind']=='题目' and course.get('unpack_zip'):
        directory,_=rule_target(root,course,item,original)
        directory.mkdir(parents=True,exist_ok=True)
        version=(item.get('updated') or item.get('published') or now().date().isoformat())[:10]
        try:
            unpacked=unpack_assignment(root,directory,target,item['title'],item.get('original') or original,version)
        except (BadZipFile,NotImplementedError,OSError,RuntimeError,ValueError) as error:
            unpacked={'unpack_warning':f'已保留 ZIP，未自动解压。{error}'}
        metadata.update(unpacked)
    db.execute('INSERT OR REPLACE INTO history VALUES(?,?,?,?,?,?,?,?)',
               (str(root),item['source'],revision(item),relative,sha,size,json.dumps(metadata,ensure_ascii=False),now().isoformat()))
    if item['kind']=='其他':
        db.execute('INSERT OR REPLACE INTO pending VALUES(?,?,?,?)',(str(root),item['source'],relative,json.dumps(metadata,ensure_ascii=False)))
    result={'status':status,'path':relative,'digest':sha,'original':metadata['original'],'category':category,**unpacked}
    if status=='archived' and previous and previous['digest']!=sha:
        result.update(change='new_version',previous_path=previous['relative'])
    return result
