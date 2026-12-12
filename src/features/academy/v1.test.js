import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../../../scripts/academy/migrate.mjs';
import { academyRouter } from './routes.js';
import { addLesson, addModule, completeLesson, readOutline } from './content.js';
import { createCourse, addCourseMember, setCourseStatus } from './courses.js';
import { writeAnswer } from './assignments.js';
import { createSession, recordAttendance, updateEnrollment } from './operationsData.js';
import { createRecurrence, changeRecurrence } from './recurrences.js';
import { generateStudioDraft, updateStudioSettings } from './studioUsage.js';
import { studioInput } from './studioContent.js';
import { syncCalendarSession } from './academyCalendar.js';

test('V1 tutoring workflows preserve access, payment history, and approved changes', async (t) => {
  const engine = new PGlite();
  t.after(() => engine.close());
  const client = { query: (sql, values) => values || !sql.includes(';') ? engine.query(sql, values ?? []) : engine.exec(sql), release() {} };
  const db = { ...client, connect: async () => client };
  await migrate(client);

  const admin = { id:'admin',role:'admin' };
  const tutor = { id:'tutor',role:'tutor' };
  const student = { id:'student',role:'student' };
  const other = { id:'other',role:'student' };
  const actors = { admin,tutor,student,other };
  const users = { findById:async (id) => ({ ...actors[id],status:'active',accountStatus:'active',name:id }) };
  let reads = 0;
  const drive = { download:async () => { reads += 1; return Readable.from(['%PDF-demo']); } };
  const app = express();
  app.use(express.json(),academyRouter({
    authenticate:(req,_res,next) => { req.user = actors[req.get('authorization')]; next(); },
    users,database:() => db,drive,
  }));
  const server = await new Promise((resolve) => { const listener = app.listen(0,'127.0.0.1',() => resolve(listener)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (actor,url, method = 'GET',body) => fetch('http://127.0.0.1:'+server.address().port+url,{
    method,headers:{ authorization:actor.id, ...body && { 'Content-Type':'application/json' } },
    ...body && { body:JSON.stringify(body) },
  });

  const course = await createCourse(db,tutor,{title:'Test course',slug:'v1-test'});
  const path = '/courses/' + course.id;
  await addCourseMember(db,admin,course.id,student.id,'student');
  await addCourseMember(db,admin,course.id,other.id,'student');
  await setCourseStatus(db,admin,course.id,'published');
  await client.query("UPDATE academy.courses SET progression_mode='assignment' WHERE id=$1",[course.id]);
  const module = await addModule(db,tutor,course.id,{title:'Practice'});
  const first = await addLesson(db,tutor,course.id,module.id,{title:'First',instructions:'Begin here'});
  const second = await addLesson(db,tutor,course.id,module.id,{title:'Second',instructions:'Private until unlocked'});
  const { rows: [assignment, lockedAssignment] } = await client.query(`INSERT INTO academy.assignments
    (course_id,lesson_id,title,instructions) VALUES($1,$2,'Homework','Explain one step'),
    ($1,$3,'Next homework','Hidden until unlocked') RETURNING id`, [course.id, first.id, second.id]);
  const pdf = randomUUID();
  const pptx = randomUUID();
  for (const [id,mime] of [[pdf,'application/pdf'],[pptx,'application/vnd.openxmlformats-officedocument.presentationml.presentation']]) {
    await client.query('INSERT INTO academy.materials(id,lesson_id,drive_file_id,name,mime_type,size_bytes,uploaded_by) VALUES($1,$2,$3,$4,$5,9,$6)',
      [id,second.id,id,id,mime,tutor.id]);
  }
  assert.equal((await readOutline(db,student,course.id)).modules[0].lessons[1].instructions,undefined);
  assert.equal((await request(student,path+'/assignments/'+lockedAssignment.id)).status,403);
  const prefix = path+'/lessons/'+second.id+'/materials/';
  assert.equal((await request(student,prefix+pdf+'/preview')).status,403);
  assert.equal(reads,0);
  await assert.rejects(completeLesson(db,student,course.id,first.id),{status:409});
  await writeAnswer(db,student,course.id,assignment.id,{answer:'I tried it.',previousAttempt:null,revision:null},true);
  const preview = await request(student,prefix+pdf+'/preview');
  assert.equal(preview.status,200);
  assert.match(preview.headers.get('content-type'), /^application\/pdf/);
  assert.equal(await preview.text(),'%PDF-demo');
  assert.equal((await request(student,prefix+pptx+'/download')).status,404);
  assert.equal((await request(other,prefix+pdf+'/preview')).status,403);

  await updateEnrollment(db,users,admin,course.id,student.id,{tutorId:tutor.id,hourlyRateCents:3000,plannedMinutes:1200});
  const past = await createSession(db,users,tutor,{courseId:course.id,tutorId:tutor.id,studentIds:[student.id],
    startsAt:'2025-11-28T19:00:00Z',scheduledMinutes:120,delivery:'in_person'});
  await recordAttendance(db,tutor,past.id,student.id,{attendance:'present',actualMinutes:90});
  await updateEnrollment(db,users,admin,course.id,student.id,{tutorId:tutor.id,hourlyRateCents:4000,plannedMinutes:1200});
  const paymentPath = '/operations/session-payments/'+past.id+'/'+student.id;
  const partial = { id:randomUUID(),status:'partial',paidAt:'2025-11-28',amountCents:2000 };
  assert.equal((await request(admin,paymentPath,'PUT',partial)).status,200);
  assert.equal((await request(admin,paymentPath,'PUT',partial)).status,200);
  const ledger = (await (await request(student,'/operations/session-payments')).json()).sessions[0];
  assert.deepEqual([ledger.status,ledger.billed_cents,ledger.paid_cents,ledger.outstanding_cents],['partial',4500,2000,2500]);
  assert.equal((await (await request(other,'/operations/session-payments')).json()).sessions.length,0);
  assert.equal((await request(student,'/operations/payments')).status,200);
  assert.deepEqual(await (await request(other,'/operations/payments')).json(),[]);
  assert.equal((await request(student,paymentPath,'PUT',partial)).status,403);
  assert.equal((await request(admin,paymentPath,'PUT',{ id:randomUUID(),status:'paid',paidAt:'2025-11-28' })).status,200);
  assert.equal((await (await request(student,'/operations/session-payments')).json()).sessions[0].status,'paid');
  assert.equal((await request(admin,paymentPath,'PUT',{ id:randomUUID(),status:'unpaid',reason:'Test correction' })).status,200);
  assert.equal((await (await request(student,'/operations/session-payments')).json()).sessions[0].status,'unpaid');

  const scheduling = { courseId:course.id,studentId:student.id,tutorId:tutor.id,weekdays:[5],
    intervalWeeks:1,scheduledMinutes:120,delivery:'in_person' };
  const draft = await createRecurrence(db,users,admin,scheduling);
  assert.equal(draft.state,'draft');
  const next = new Date(Date.now()+86400000);
  while (next.getUTCDay() !== 5) next.setUTCDate(next.getUTCDate()+1);
  const startDate = next.toISOString().slice(0,10);
  const update = { ...scheduling, action:'update',startDate,startTime:'14:00' };
  await changeRecurrence(db,tutor,draft.id,update);
  const occurrenceQuery = "SELECT count(*)::int AS qty FROM academy.sessions WHERE recurring_schedule_id=$1 AND state<>'cancelled'";
  const qty = async () => (await client.query(occurrenceQuery,[draft.id])).rows[0].qty;
  assert.ok(await qty() >= 7 && await qty() <= 9);
  await changeRecurrence(db,admin,draft.id,{action:'pause'});
  assert.equal(await qty(),0);
  await changeRecurrence(db,admin,draft.id,{action:'resume'});
  assert.ok(await qty() >= 7);

  let calendarEvent;
  const fakeCalendar = () => ({
    calendarId:'fixtures@group.calendar.google.com',api:{events:{
      patch:async () => { throw Object.assign(new Error(),{ code:404 }); },
      insert:async (data) => { calendarEvent = data; },
    }},
  });
  await syncCalendarSession(db,tutor,past.id,fakeCalendar);
  assert.equal(calendarEvent.sendUpdates,'none');
  assert.equal(calendarEvent.requestBody.attendees,undefined);
  assert.equal(calendarEvent.requestBody.start.timeZone,'America/Toronto');

  await updateStudioSettings(db,admin,{enabled:true,model:'claude-haiku-5-5',dailyCents:100,monthlyCents:1000,hourlyLimit:4});
  const provider = {ready:() => true,generate:async () => ({
    usage:{input_tokens:12,output_tokens:20},
    content:[{type:'text',text:JSON.stringify({title:'Edited lesson',description:'',modules:[{title:'Practice',lesson:'Try the revised steps.'}]})}],
  })};
  const job = await generateStudioDraft(db,tutor,studioInput({topic:'Practical education',materials:['lesson']}),{courseId:course.id},provider);
  const proposal = await request(tutor,'/studio/drafts/'+job.id+'/proposal','POST',{operation:'lesson',targetId:first.id});
  assert.equal(proposal.status,201);
  const proposalId = (await proposal.json()).id;
  const apply = '/studio/proposals/'+proposalId+'/apply';
  const lessonText = async () => (await readOutline(db,student,course.id)).modules[0].lessons[0].instructions;
  assert.equal(await lessonText(),'Begin here');
  assert.equal((await request(tutor,apply,'POST',{})).status,400);
  assert.equal((await request(tutor,apply,'POST',{confirm:true})).status,200);
  assert.equal((await request(tutor,apply,'POST',{confirm:true})).status,200);
  assert.equal(await lessonText(),'Try the revised steps.');
  assert.equal((await request(tutor,'/studio/proposals/'+proposalId+'/restore','POST',{confirm:true})).status,200);
  assert.equal(await lessonText(),'Begin here');
  assert.equal((await (await request(tutor,'/studio/history')).json()).drafts[0].id,job.id);

  const bulkProvider = { ready:() => true,generate:async () => ({
    usage:{ input_tokens:12,output_tokens:20 },
    content:[{ type:'text',text:JSON.stringify({ title:'Two edits',description:'',modules:[
      { title:'Practice one',lesson:'Try the first practice.' },
      { title:'Practice two',lesson:'Try the second practice.' },
    ] }) }],
  }) };
  const bulk = await generateStudioDraft(db,tutor,studioInput({topic:'Review two draft lessons',moduleCount:2,materials:['lesson']}),
    {courseId:course.id},bulkProvider);
  const bulkPath = '/studio/drafts/'+bulk.id+'/proposal';
  assert.equal((await request(tutor,bulkPath,'POST',{operation:'update-lessons',lessonIds:[first.id,first.id]})).status,400);
  assert.equal((await request(tutor,bulkPath,'POST',{operation:'update-lessons',lessonIds:[first.id,randomUUID()]})).status,404);
  const bulkReview = await request(tutor,bulkPath,'POST',{operation:'update-lessons',lessonIds:[first.id,second.id]});
  assert.equal(bulkReview.status,201);
  const reviewed = await bulkReview.json();
  assert.deepEqual(reviewed.previous.lessons.map(({ id }) => id),[first.id,second.id]);
  assert.equal(await lessonText(),'Begin here');
  assert.equal((await request(tutor,'/studio/proposals/'+reviewed.id+'/apply','POST',{confirm:true})).status,200);
  assert.equal(await lessonText(),'Try the first practice.');
  assert.equal((await request(tutor,'/studio/proposals/'+reviewed.id+'/restore','POST',{confirm:true})).status,200);
  assert.equal(await lessonText(),'Begin here');
});
