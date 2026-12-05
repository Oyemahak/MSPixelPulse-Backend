import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../../../scripts/academy/migrate.mjs';
import { academyRouter } from './routes.js';
import { addLesson, addModule } from './content.js';
import { addCourseMember, createCourse, setCourseStatus } from './courses.js';
import { validateLessonBlocks } from './lessonBlocks.js';

test('lesson blocks validate typed fields and admit only safe image locations', () => {
  const base = { id:'sample',type:'illustration',title:'Sample',alt:'An illustration',body:'' };
  assert.throws(() => validateLessonBlocks([{ ...base,url:'javascript:alert(1)' }]),{ status:400 });
  const illustrated = { ...base,url:'https://example.invalid/photo.png',markers:[{ x:15,y:25,label:'Button' }] };
  assert.throws(() => validateLessonBlocks([{ ...illustrated,markers:[null] }]),{ status:400 });
  assert.throws(() => validateLessonBlocks([{ ...illustrated,markers:[{ ...illustrated.markers[0],x:-20 }] }]),{ status:400 });
  assert.deepEqual(validateLessonBlocks([{ ...illustrated,untrusted:'unused' }]),[illustrated]);
  assert.throws(() => validateLessonBlocks([illustrated,illustrated]),{ status:400 });
});

test('lesson blocks respect course access and versions, and the student sees only the presentation', async (t) => {
  const engine = new PGlite();
  t.after(() => engine.close());
  const client = { query:(sql,values) => values ? engine.query(sql,values) : engine.exec(sql),release() {} };
  const db = { ...client,connect:async () => client };
  await migrate(client);
  const actors = {
    admin:{ id:'admin',role:'admin' }, tutor:{ id:'tutor',role:'tutor' },
    student:{ id:'student',role:'student' }, outsider:{ id:'outsider',role:'student' },
  };
  const users = { findById:async (id) => ({ ...actors[id],status:'active',accountStatus:'active' }) };
  const app = express();
  app.use(express.json(),academyRouter({
    authenticate:(req,_res,next) => { req.user = actors[req.get('authorization')]; next(); },
    users,database:() => db,
  }));
  const server = await new Promise((resolve) => { const listener = app.listen(0,'127.0.0.1',() => resolve(listener)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (actor,url,method = 'GET',body) => fetch('http://127.0.0.1:' + server.address().port + url,{
    method,headers:{ authorization:actor.id,'Content-Type':'application/json' },body:JSON.stringify(body),
  });
  const { admin,tutor,student,outsider } = actors;
  const course = await createCourse(db,tutor,{ title:'Practice lesson',slug:'practice-blocks' });
  const module = await addModule(db,tutor,course.id,{ title:'Practice' });
  const lesson = await addLesson(db,tutor,course.id,module.id,{ title:'First lesson',instructions:'Begin' });
  const path = '/courses/' + course.id + '/lessons/' + lesson.id;
  await addCourseMember(db,admin,course.id,student.id,'student');
  await setCourseStatus(db,admin,course.id,'published');
  const blocks = [{ id:'first',type:'walkthrough',title:'Read one step',items:[{ label:'Open',detail:'Find the folder' }] }];
  assert.equal((await request(outsider,path+'/blocks')).status,404);
  assert.equal((await request(student,path+'/blocks','PUT',{ blocks,version:0 })).status,403);
  const saved = await request(tutor,path+'/blocks','PUT',{ blocks,version:0 });
  assert.equal(saved.status,200);
  assert.deepEqual(await saved.json(),{ blocks,version:1 });
  assert.equal((await request(tutor,path+'/blocks','PUT',{ blocks:[],version:0 })).status,409);
  assert.deepEqual(await (await request(student,path+'/blocks')).json(),{ blocks,version:1 });

  const fileRows = [
    ['deck.pptx','application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['handout.pdf','application/pdf'], ['deck-slides.pdf','application/pdf'],
  ];
  for (const [name,mime] of fileRows) {
    const id = randomUUID();
    await client.query(`INSERT INTO academy.materials(id,lesson_id,name,mime_type,drive_file_id,size_bytes,uploaded_by)
      VALUES($1,$2,$3,$4,$5,10,$6)`,[id,lesson.id,name,mime,id,tutor.id]);
  }
  const studentFiles = await (await request(student,path+'/materials')).json();
  assert.deepEqual(studentFiles.materials.map(({ name,presentation }) => [name,presentation]),[['deck-slides.pdf',true]]);
  assert.equal((await (await request(tutor,path+'/materials')).json()).materials.length,3);
  assert.equal((await request(outsider,path+'/materials')).status,404);
});
