from datetime import date, timedelta
import hashlib
from io import BytesIO, StringIO, TextIOWrapper
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import host
import web_learning as core


class ArchiveTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        # The native entry point resolves the selected root before calling infer.
        base = Path(self.temp.name).resolve()
        self.root = base / 'library'
        self.root.mkdir()
        self.folder = self.root / '抽象代数'
        self.stage = base / 'download.pdf'
        (self.folder/'作业/questions').mkdir(parents=True)
        (self.folder/'作业/answers').mkdir()
        for week in (9,10):
            (self.folder/f'作业/questions/第{week}周作业与提示-题目.pdf').write_bytes(b'%PDF- unrelated')
        self.stage.write_bytes(b'%PDF- actual data')
        previous = core.APP
        core.APP = base / 'state'
        self.addCleanup(setattr,core,'APP',previous)
        self.addCleanup(self.temp.cleanup)
        self.day=core.now().date().isoformat()
        self.courses=core.infer(self.root,[{'id':'test-course','name':'抽象代数'}])
        self.item={'course_id':'test-course','course_name':'抽象代数','source':'test:1','title':'第十一周作业与提示',
                   'published':self.day,'kind':'题目','bytes':self.stage.stat().st_size,'ext':'.pdf'}
        self.cfg={'root':str(self.root),'confirmed':True,'agent':True,'agent_default':True,
                  'defaults':core.DEFAULTS.copy(),'courses':self.courses}

    def save_config(self):
        with core.database() as db:
            core.approved(db,self.cfg)

    def save_item(self,item=None,**kwargs):
        with core.database() as db:
            return core.archive(db,item or self.item,self.stage,**kwargs)

    def test_mcp_reads_utf8_course_names_even_with_legacy_console_encoding(self):
        self.save_config()
        request={'jsonrpc':'2.0','id':1,'method':'tools/call','params':{
            'name':'sync_courses','arguments':{'courses':['抽象代数']}}}
        payload=(json.dumps(request,ensure_ascii=False)+'\n').encode('utf-8')
        with patch('sys.stdin',TextIOWrapper(BytesIO(payload),encoding='cp1252')), patch('sys.stdout',StringIO()):
            host.mcp()
        with core.database() as db:
            queued=host.native_call(db,'claim',{})
        self.assertEqual(queued['params']['courses'],['抽象代数'])

    def test_confirmation_and_inferred_subfolder(self):
        self.assertEqual(self.courses['test-course']['rules']['题目']['directory'],'作业/questions')
        self.assertEqual(self.courses['test-course']['rules']['答案']['directory'],'作业/answers')
        with self.assertRaisesRegex(ValueError,'先确认'):
            self.save_item()
        self.save_config()
        result=self.save_item()
        self.assertEqual(result['path'],'抽象代数/作业/questions/第11周作业与提示-题目.pdf')
        self.assertEqual(self.save_item()['status'],'known')

    def test_rename_move_and_course_relink(self):
        self.save_config()
        old=self.root/self.save_item()['path']
        self.folder.rename(self.root/'抽代')
        result=self.save_item()
        self.assertEqual(result['status'],'relinked')
        current=self.root/result['path']
        target=current.parent/'改过的名字.pdf'
        current.rename(target)
        self.assertEqual(self.save_item()['path'],target.relative_to(self.root).as_posix())
        self.assertFalse(old.exists())

    def test_duplicate_copies_do_not_relink_without_a_unique_course_match(self):
        self.save_config()
        old=self.root/self.save_item()['path']
        content=old.read_bytes()
        other=self.root/'其他课程'
        other.mkdir()
        (other/old.name).write_bytes(content)
        old.unlink()
        self.assertEqual(self.save_item()['status'],'missing_ask')
        for label in ('副本一','副本二'):
            old.with_name(label+'.pdf').write_bytes(content)
        self.assertEqual(self.save_item()['status'],'local_conflict')

    def test_cannot_save_overlapping_courses_or_change_rules_mid_run(self):
        other=self.courses['test-course'] | {'name':'另一门课','relative':'抽象代数/作业'}
        with core.database() as db:
            with self.assertRaisesRegex(ValueError,'互相包含'):
                core.approved(db,self.cfg | {'courses':self.courses | {'different':other}})
        self.save_config()
        with core.database() as db:
            token=host.begin(db)['token']
        with core.database() as db:
            with self.assertRaisesRegex(ValueError,'同步正在进行'):
                host.native_call(db,'config_save',self.cfg)
            db.rollback()
            host.native_call(db,'finish',{'token':token})

    def test_infer_prefers_selected_semester_directory(self):
        for semester in ('2025-2026春', '2025-2026夏'):
            (self.root / semester / '抽象代数').mkdir(parents=True)
        courses = [{'id':'2025-2026-sample', 'name':'抽象代数', 'semester':'2025-2026夏'}]
        inferred = core.infer(self.root,courses)['2025-2026-sample']
        self.assertEqual(inferred['relative'],'2025-2026夏/抽象代数')
        self.assertTrue(inferred['local_exists'])

    def test_directory_alias_and_explicit_course_mapping(self):
        physics = self.root / '大学物理(2)'
        physics.mkdir()
        course = {'id':'physics', 'name':'大学物理B(2)'}
        self.assertEqual(core.infer(self.root,[course])['physics']['relative'],physics.name)
        slides = self.root / '程序课' / 'Slides'
        slides.mkdir(parents=True)
        for name in ('01_类与对象.ppt', '02_封装性.ppt'):
            (slides / name).write_bytes(b'fixture')
        cpp = {'id':'cpp', 'name':'C++程序设计实践'}
        proposed = core.infer(self.root,[cpp])['cpp']
        self.assertFalse(proposed['local_exists'])
        self.assertFalse((self.root / proposed['relative']).exists())
        manual = core.infer(self.root,[cpp | {'relative':'程序课'}])['cpp']
        rule = manual['rules']['课件']
        self.assertTrue(manual['local_exists'])
        self.assertEqual(rule['directory'],'Slides')
        self.assertEqual(rule['template'],'{number:02d}_{topic}')
        item = {'title':'第3讲 多态性', 'kind':'课件'}
        self.assertEqual(core.rule_target(self.root,manual,item,'03_多态性.ppt'),(slides,'03_多态性'))
        with self.assertRaisesRegex(ValueError,'无效'):
            core.infer(self.root,[cpp | {'relative':'../资料'}])

    def test_infer_empty_or_unrelated_directory_does_not_write(self):
        root = self.root / '普通目录'
        root.mkdir()
        course = {'id':'math', 'name':'数学分析(3)'}
        for existing in ([], ['README.txt']):
            for name in existing:
                (root / name).write_text('unrelated',encoding='utf-8')
            result = core.infer(root,[course])['math']
            self.assertFalse(result['local_exists'])
            self.assertEqual(result['relative'],'数学分析(3)')
            self.assertEqual(sorted(p.name for p in root.iterdir()),existing)

    def test_reread_uses_recorded_file_kind_after_move_and_ignores_bad_suffix(self):
        self.courses['test-course']['rules']['课件'].update(directory='第{number}讲',template='{title}-答案')
        self.save_config()
        recordings=self.folder/'上课讲的内容'
        archived_paths=[]
        for index,title in [(20,'第二十次课'),(21,'第二十一次课')]:
            data=f'%PDF-{index} lecture'.encode()
            self.stage.write_bytes(data)
            item=self.item|{'kind':'课件','source':f'lecture:{index}','title':title,'bytes':len(data)}
            archived_paths.append(self.save_item(item)['path'])
            destination=recordings/f'第{index}讲'/f'{title}-答案.pdf'
            destination.parent.mkdir(parents=True)
            (self.root/archived_paths[-1]).rename(destination)
        true_answer=self.folder/'作业/answers/第9周作业-答案.pdf'
        true_answer.write_bytes(b'%PDF-answer')
        request=[{'id':'test-course','name':'抽象代数','relative':'抽象代数'}]
        with core.database() as db:
            rules=core.infer(self.root,request,db=db)['test-course']['rules']
            self.assertEqual(rules['课件']['directory'],'上课讲的内容')
            self.assertEqual(rules['课件']['template'],'{title}')
            self.assertCountEqual(rules['课件']['examples'],[
                '上课讲的内容/第20讲/第二十次课-答案.pdf','上课讲的内容/第21讲/第二十一次课-答案.pdf'])
            self.assertEqual(rules['答案']['examples'],['作业/answers/第9周作业-答案.pdf'])
            contents=self.folder/'未命名资料'
            recordings.rename(contents)
            rules=core.infer(self.root,request,db=db)['test-course']['rules']
            self.assertEqual(len(rules['课件']['examples']),2)
            self.assertEqual(rules['答案']['examples'],['作业/answers/第9周作业-答案.pdf'])
            self.assertCountEqual([row[0] for row in db.execute('SELECT relative FROM history')],archived_paths)

    def test_untracked_lecture_samples_use_clear_parent_folder(self):
        original=self.folder/'上课讲的内容/第20讲'
        original.mkdir(parents=True)
        (original/'lecture20-答案.pdf').write_bytes(b'fixture')
        rules=core.infer(self.root,[{'id':'test-course','name':'抽象代数'}])['test-course']['rules']
        self.assertEqual(rules['课件']['directory'],'上课讲的内容')
        self.assertEqual(rules['答案']['examples'],[])

    def test_empty_numbered_lecture_folders_are_naming_samples(self):
        local = self.root/'围棋'
        for lesson in ('第一讲','第二讲'):
            (local/lesson).mkdir(parents=True)
        course = {'id':'go','name':'围棋与中国文化','relative':'围棋'}
        inferred = core.infer(self.root,[course])['go']
        rule = inferred['rules']['课件']
        self.assertEqual(rule['directory'],'第{number_cn}讲')
        self.assertCountEqual(rule['examples'],['第一讲/','第二讲/'])
        self.assertEqual(sorted(p.name for p in local.iterdir()),['第一讲','第二讲'])
        self.assertEqual(core.rule_target(self.root,inferred,{'kind':'课件','title':'第三讲 布局'})[0],local/'第三讲')
        self.assertEqual(core.rule_target(self.root,inferred,{'kind':'课件','title':'棋谱'})[0],local/'课件')
        rule['directory']='归档/第{number:02d}讲'
        self.assertEqual(core.rule_target(self.root,inferred,{'kind':'课件','title':'第三讲 布局'})[0],local/'归档/第03讲')

    def test_filename_placeholders_use_single_braces_and_numeric_padding(self):
        rule={'directory':'课件','template':'第{number:02d}讲_{topic}'}
        core.verify_rule(self.root,'抽象代数','课件',rule)
        with self.assertRaisesRegex(ValueError,'补零格式'):
            core.verify_rule(self.root,'抽象代数','课件',rule|{'template':'{title:02d}'})
        with self.assertRaisesRegex(ValueError,'文件名模板只能使用'):
            core.verify_rule(self.root,'抽象代数','课件',rule|{'template':'{{title}}'})

    def archive_homework_zip(self, member):
        upload = self.stage.with_name('HW2.zip')
        with ZipFile(upload,'w') as archive:
            archive.writestr(member,'teacher source')
        self.courses['test-course']['unpack_zip']=True
        self.save_config()
        item = self.item | {'title':'第二次作业','ext':'.zip','bytes':upload.stat().st_size}
        with core.database() as db:
            result = core.archive(db,item,upload)
            self.assertEqual(core.decide(db,item)['status'],'known')
        self.assertTrue((self.root/result['path']).is_file())
        return result

    def test_zip_homework_reuses_identical_original(self):
        existing = self.folder/'作业/questions/HW2_original'
        existing.mkdir()
        (existing/'starter.py').write_text('teacher source')
        result = self.archive_homework_zip('HW2/starter.py')
        self.assertEqual(result['unpacked_path'],existing.relative_to(self.root).as_posix())
        self.assertTrue(result['unpacked_reused'])

    def test_zip_homework_preserves_modified_and_finished_directories(self):
        parent = self.folder/'作业/questions'
        original = parent/'HW2_original'
        finished = parent/'HW2_finished'
        original.mkdir()
        finished.mkdir()
        (original/'starter.py').write_text('my edits')
        (finished/'starter.py').write_text('teacher source')
        result = self.archive_homework_zip('HW2/starter.py')
        location = self.root/result['unpacked_path']
        self.assertTrue(location.name.startswith('HW2_original（'))
        self.assertEqual((location/'starter.py').read_text(),'teacher source')
        self.assertEqual((original/'starter.py').read_text(),'my edits')
        self.assertEqual((finished/'starter.py').read_text(),'teacher source')

    def test_zip_with_conflicting_homework_numbers_is_retained(self):
        result = self.archive_homework_zip('HW3/starter.py')
        self.assertIn('编号',result['unpack_warning'])
        self.assertNotIn('unpacked_path',result)

    def test_revision_keeps_old_and_type_suffix(self):
        self.save_config()
        first=self.root/self.save_item()['path']
        self.stage.write_bytes(b'%PDF- changed data')
        revision=self.item|{'bytes':self.stage.stat().st_size}
        outcome=self.save_item(revision)
        new=self.root/outcome['path']
        self.assertEqual(outcome['change'],'new_version')
        self.assertEqual(outcome['previous_path'],first.relative_to(self.root).as_posix())
        self.assertTrue(new.name.endswith('版）-题目.pdf'))
        self.assertEqual(first.read_bytes(),b'%PDF- actual data')
        self.assertEqual(new.read_bytes(),b'%PDF- changed data')

    def test_synced_archive_is_in_report_before_run_finishes(self):
        self.save_config()

        def native(op, **data):
            with core.database() as db:
                return host.native_call(db,op,data)

        report=native('report_start',mode='sync',courses=['抽象代数'])
        token=native('arm',report_id=report)['token']
        item=self.item|{'location':'https://learn.tsinghua.edu.cn/f/wlxt/item?wlkcid=test&xszyid=private&token=private'}
        native('plan',token=token,items=[item])
        self.assertEqual(native('report_get',id=report)['items'][0]['status'],'download')
        native('archive',token=token,item=item,path=str(self.stage))
        in_progress=native('report_get',id=report)
        self.assertEqual(in_progress['report']['state'],'running')
        self.assertEqual(in_progress['items'][0]['status'],'archived')
        self.assertEqual(in_progress['items'][0]['url'],'https://learn.tsinghua.edu.cn/f/wlxt/item?wlkcid=test')
        native('finish',token=token)
        native('report_finish',id=report,state='done',warnings=['示例提醒'])
        reviewed=native('report_review',id=report,reviewed=True)
        self.assertTrue(reviewed)
        self.assertEqual(native('report_list')['reports'][0]['warnings'],['示例提醒'])

    def test_filter_guards_and_per_course_overrides(self):
        self.cfg['defaults']['kinds']=['课件']
        self.courses['test-course']['filters']={'kinds':['题目']}
        self.save_config()
        with core.database() as db:
            self.assertEqual(core.decide(db,self.item)['status'],'download')
            self.assertEqual(core.decide(db,self.item,{'kinds':['答案']})['status'],'excluded')
            self.assertEqual(core.decide(db,self.item|{'title':'习题课资料'})['status'],'excluded')
            self.assertEqual(core.decide(db,self.item|{'bytes':110_000_000})['status'],'size_ask')
            self.assertEqual(core.decide(db,self.item|{'bytes':None})['status'],'unknown_size_ask')
            self.assertEqual(core.decide(db,self.item|{'published':None})['status'],'date_ask')
            self.assertEqual(core.decide(db,self.item|{'published':'2026-01-01'},today=date(2026,12,5))['status'],'outside_range')

    def test_archive_subtypes_can_be_filtered_without_changing_broad_filters(self):
        self.save_config()
        base=self.item|{'kind':'课件','title':'第二讲 群作用'}
        preview=base|{'title':'第二讲预习'}
        notes=base|{'section':'课堂笔记'}
        optional=self.item|{'title':'第二讲附加题'}
        with core.database() as db:
            for item,kind in ((preview,'预习'),(notes,'课堂笔记'),(optional,'选做题'),(optional|{'kind':'答案'},'选做题答案')):
                self.assertEqual(core.decide(db,item,{'kinds':[kind]})['status'],'download')
            self.assertEqual(core.decide(db,preview,{'kinds':['普通课件']})['status'],'excluded')
            self.assertEqual(core.decide(db,base,{'kinds':['普通课件']})['status'],'download')
            self.assertEqual(core.decide(db,preview,{'kinds':['课件']})['status'],'download')
            self.assertEqual(core.decide(db,notes,{'kinds':['预习']})['status'],'excluded')
            self.assertEqual(core.decide(db,base|{'original':'02_12-06_群作用.pdf'},
                                         {'kinds':['预习']})['status'],'excluded')

    def test_uses_original_attachment_evidence_without_archiving_an_excluded_subtype(self):
        self.save_config()
        original=self.stage.with_name('第2讲_预习.pdf')
        original.write_bytes(self.stage.read_bytes())
        item=self.item|{'kind':'课件','title':'第2讲'}
        with core.database() as db:
            rejected=core.archive(db,item,original,opts={'kinds':['普通课件']})
            self.assertEqual(rejected['status'],'excluded_after_download')
            self.assertEqual(rejected['category'],'预习')
            self.assertIsNone(db.execute('SELECT source FROM history').fetchone())
            saved=core.archive(db,item,original,opts={'kinds':['课件']})
            self.assertEqual(saved['category'],'预习')
            self.assertEqual(core.decide(db,item,{'kinds':['预习']})['status'],'known')

    def test_expired_history_never_touches_local_files_or_bypasses_filter(self):
        self.save_config()
        self.assertEqual(self.save_item()['status'],'archived')
        today=date.fromisoformat(self.day)+timedelta(days=7)
        with core.database() as db:
            with patch.object(core,'chosen_root') as root, patch.object(core,'lookup') as lookup, \
                 patch.object(core,'relink_course') as relink, patch.object(core,'digest') as digest:
                for options,approved in [({'period':'7'},[]),({'period':'7','rehash':True},['test:1'])]:
                    outcome=core.decide(db,self.item,options,approved,today=today)
                    self.assertEqual(outcome,{'status':'outside_range'})
                for operation in (root,lookup,relink,digest):
                    operation.assert_not_called()
            self.assertEqual(core.decide(db,self.item,{'period':'7'},today=today-timedelta(days=1))['status'],'known')
            self.assertEqual(core.decide(db,self.item,{'period':'all'},today=today)['status'],'known')

    def test_date_window_is_inclusive_and_honors_updates_and_overrides(self):
        self.courses['test-course']['filters']={'period':'14'}
        self.save_config()
        today=date(2026,12,27)
        with core.database() as db:
            def check(published,options=None,**extra):
                return core.decide(db,self.item|{'published':published}|extra,options,today=today)['status']
            week={'period':'7'}
            self.assertEqual(check('2026-12-20'),'download')
            self.assertEqual(check('2026-12-20 23:59',week),'outside_range')
            self.assertEqual(check('2026-12-20',week,updated='2026-12-21'),'download')
            self.assertEqual(check('2026-12-27 23:59',week),'download')
            self.assertEqual(check('2026-12-28',week),'outside_range')
            self.assertEqual(check('2026-12-24',{'period':'custom','start':'2026-12-20','end':'2026-12-23'}),'outside_range')
            self.assertEqual(check(None,week|{'unknown_date':'skip'}),'date_skip')
            self.assertEqual(check(None,week|{'unknown_date':'allow'}),'download')

    def test_old_client_plan_preserves_order_but_omits_expired_report_entries(self):
        self.save_config()
        self.save_item()
        options={'period':'custom','start':self.day,'end':self.day}
        old=self.item|{'published':'2000-01-01','source':'test:expired'}
        with core.database() as db:
            run=host.native_call(db,'report_start',{'mode':'scan','filter':options})
            db.commit()
            token=host.native_call(db,'arm',{'report_id':run})['token']
            db.commit()
            plan=host.native_call(db,'plan',{'token':token,'items':[old,self.item],'filter':options,'preview':True})
            self.assertEqual([x['status'] for x in plan],['outside_range','known'])
            report=host.native_call(db,'report_get',{'id':run})
            self.assertEqual(report['counts'],{'known':1})
            self.assertEqual([x['source'] for x in report['items']],['test:1'])

    def test_deadline_only_excludes_certainly_old_homework(self):
        self.save_config()
        day=date(2026,12,6)
        item=self.item|{'published':None,'due':'2026-10-04 23:59'}
        with core.database() as db:
            skipped=core.decide(db,item,today=day)
            self.assertEqual(skipped,{'status':'outside_range','date_reason':'deadline_before_window'})
            self.assertEqual(core.decide(db,item|{'due':'2026-11-22 23:59'},today=day)['status'],'date_ask')
            self.assertEqual(core.decide(db,item|{'due':'2026-11-06'},today=day)['status'],'date_ask')
            self.assertEqual(core.decide(db,item|{'kind':'答案'},today=day)['status'],'date_ask')
            self.assertEqual(core.decide(db,item|{'published':'2026-12-01'},today=day)['status'],'download')

    def test_failed_validation_and_missing_file(self):
        self.save_config()
        bad=self.item|{'bytes':12}
        with self.assertRaisesRegex(ValueError,'不符'):
            self.save_item(bad)
        output=self.root/self.save_item()['path']
        output.unlink()
        self.assertEqual(self.save_item()['status'],'missing_ask')
        self.assertEqual(self.save_item(allow=['test:1'])['status'],'archived')

    def test_writes_stay_within_approved_root(self):
        self.courses['test-course']['rules']['题目']['directory']='../外面'
        with self.assertRaisesRegex(ValueError,'无效'):
            self.save_config()

    def test_mcp_queue_and_rules(self):
        self.save_config()
        with core.database() as db:
            requested=host.mcp_call(db,'sync_courses',{'courses':['抽代'],'filter':{'period':'14'}})
            self.assertEqual(requested['status'],'queued')
        with core.database() as db:
            task=host.native_call(db,'claim',{})
            self.assertEqual(task['params']['filter']['period'],'14')
        with core.database() as db:
            host.native_call(db,'complete',{'id':task['id'],'summary':{}})
            self.assertEqual(host.request_status(db,task['id'])['status'],'done')
            db.commit()
        with core.database() as db:
            with self.assertRaisesRegex(ValueError,'明确'):
                host.mcp_call(db,'save_course_rule',{'course_id':'test-course','kind':'题目'})

    def test_agent_can_classify_pending_after_reading(self):
        self.save_config()
        body='第十一周课堂练习'
        item=self.item|{'kind':'其他','ext':'.md','body':body,'bytes':None,
                        'body_digest':hashlib.sha256(body.encode()).hexdigest()}
        with core.database() as db:
            result=core.archive(db,item)
            db.commit()
        self.assertIn('待分类',result['path'])
        with core.database() as db:
            inspected=host.inspect_pending(db,'test:1')
            self.assertIn(body,inspected['snippets'][0]['text'])
            classified=host.mcp_call(db,'classify_item',{'source':'test:1','kind':'题目'})
        with core.database() as db:
            report=host.mcp_call(db,'archive_status',{'report_id':classified['report_id']})
            self.assertEqual(report['items'][0]['previous_path'],result['path'])
            self.assertEqual(report['items'][0]['status'],'classified')
        self.assertIn('作业/questions',classified['path'])
        self.assertFalse((self.root/result['path']).exists())

    def test_manual_classification_uses_the_current_root_without_agent(self):
        self.cfg['agent']=False
        self.save_config()
        item=self.item | {'kind':'其他'}
        saved=self.save_item(item)
        with core.database() as db:
            pending=host.native_call(db,'pending_summary',{})
            self.assertEqual(pending[0]['source'],item['source'])
            self.assertNotIn(str(self.root),str(pending))
            with self.assertRaisesRegex(ValueError,'目录已变更'):
                host.native_call(db,'manual_classify',{'root':'old','source':item['source'],'kind':'题目'})
            db.rollback()
            params={'root':core.config(db)['root'],'source':item['source'],'kind':'题目'}
            result=host.native_call(db,'manual_classify',params)
            self.assertIn('作业/questions',result['path'])
            self.assertEqual(host.native_call(db,'pending_summary',{}),[])
        self.assertTrue((self.root/result['path']).is_file())
        self.assertFalse((self.root/saved['path']).exists())


if __name__=='__main__':
    unittest.main()
