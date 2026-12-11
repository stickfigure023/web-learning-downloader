import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assignmentDates} from '../extension/learn.js';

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
