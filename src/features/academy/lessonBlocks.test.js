import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'academy-presentation-preview-fixture';
  t.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  let driveFile;
  const app = express();
  app.use(express.json(),academyRouter({
    authenticate:(req,_res,next) => { req.user = actors[req.get('authorization')]; next(); },
    users,database:() => db,
    drive: {
      folder: async () => 'fixture-folder',
      start: async ({ appProperties, mimeType, parentId, size }) => {
        driveFile = { appProperties: { ...appProperties, mspixelpulseManaged: 'true' }, mimeType, parents: [parentId], size };
        return { uploadUrl: 'https://drive.example.test/upload' };
      },
      metadata: async () => driveFile,
    },
  }));
  const server = await new Promise((resolve) => { const listener = app.listen(0,'127.0.0.1',() => resolve(listener)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (actor,url,method = 'GET',body) => fetch('http://127.0.0.1:' + server.address().port + url,{
    method,headers:{ authorization:actor.id,'Content-Type':'application/json' },
    body:method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(body ?? {}),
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
  const legacyIds = [];
  for (const [name,mime] of fileRows) {
    const id = randomUUID();
    legacyIds.push(id);
    await client.query(`INSERT INTO academy.materials(id,lesson_id,name,mime_type,drive_file_id,size_bytes,uploaded_by)
      VALUES($1,$2,$3,$4,$5,10,$6)`,[id,lesson.id,name,mime,id,tutor.id]);
  }
  const studentFiles = await (await request(student,path+'/materials')).json();
  assert.deepEqual(studentFiles.materials.map(({ name,presentation }) => [name,presentation]),[['deck-slides.pdf',true]]);
  assert.equal((await (await request(tutor,path+'/materials')).json()).materials.length,3);
  assert.equal((await request(outsider,path+'/materials')).status,404);

  const materialsPath = path + '/materials';
  const [sourceId, handoutId, legacyPreviewId] = legacyIds;
  const previewBody = { name: 'Class presentation.pdf', size: 12, presentationFor: sourceId };
  const filePath = (id) => materialsPath + '/' + id;
  const otherLesson = await addLesson(db,tutor,course.id,module.id,{ title:'Second lesson',instructions:'Continue' });
  const otherMaterials = '/courses/' + course.id + '/lessons/' + otherLesson.id + '/materials';
  const previewIds = async () => (await (await request(student,materialsPath)).json()).materials.map(({ id }) => id);
  async function upload(body) {
    const started = await request(tutor,materialsPath+'/upload','POST',body);
    assert.equal(started.status,200);
    const { token } = await started.json();
    return request(tutor,materialsPath+'/complete','POST',{ token,driveId:randomUUID() });
  }

  assert.equal((await request(tutor,otherMaterials+'/upload','POST',previewBody)).status,404);
  assert.equal((await request(student,materialsPath+'/upload','POST',previewBody)).status,403);
  assert.equal((await request(tutor,materialsPath+'/upload','POST',{ ...previewBody,presentationFor:handoutId })).status,400);
  assert.equal((await request(tutor,materialsPath+'/upload','POST',{ ...previewBody,name:'document.docx' })).status,400);
  assert.equal((await request(tutor,filePath(legacyPreviewId),'DELETE')).status,204);

  const uploaded = await upload(previewBody);
  assert.equal(uploaded.status,201);
  const { id: previewId, presentationFor } = await uploaded.json();
  assert.equal(presentationFor,sourceId);
  assert.equal((await upload(previewBody)).status,409);
  assert.equal((await request(tutor,filePath(sourceId),'PATCH',{ name:'Renamed deck.pptx' })).status,204);
  assert.deepEqual(await previewIds(),[previewId]);
  assert.equal((await request(student,filePath(sourceId)+'/preview','HEAD')).status,404);
  const preview = await request(student,filePath(previewId)+'/preview','HEAD');
  assert.equal(preview.status,200);
  assert.equal(preview.headers.get('content-disposition'),'inline');
  assert.equal((await request(outsider,filePath(previewId)+'/preview','HEAD')).status,404);

  const replaced = await upload({ name:'Replacement.pptx',size:12,replaceId:sourceId });
  assert.equal(replaced.status,201);
  const { id: replacementId } = await replaced.json();
  assert.deepEqual(await previewIds(),[handoutId]);
  assert.equal((await request(student,filePath(previewId)+'/preview','HEAD')).status,404);
  const newPreview = await upload({ ...previewBody,presentationFor:replacementId });
  assert.equal(newPreview.status,201);
  const { id: newPreviewId } = await newPreview.json();
  assert.deepEqual(await previewIds(),[newPreviewId]);
  assert.equal((await request(tutor,filePath(replacementId),'DELETE')).status,204);
  assert.deepEqual(await previewIds(),[handoutId]);
  assert.equal((await request(tutor,filePath(sourceId)+'/restore','POST')).status,204);
  assert.deepEqual(await previewIds(),[previewId]);
  assert.equal((await request(student,filePath(newPreviewId)+'/preview','HEAD')).status,404);

  const replacedPreview = await upload({ name:'Updated slides.pdf',size:12,replaceId:previewId });
  assert.equal(replacedPreview.status,201);
  const { id: replacedPreviewId } = await replacedPreview.json();
  assert.deepEqual(await previewIds(),[replacedPreviewId]);
  assert.equal((await request(tutor,filePath(previewId)+'/restore','POST')).status,204);
  assert.deepEqual(await previewIds(),[previewId]);
  assert.equal((await request(student,filePath(replacedPreviewId)+'/preview','HEAD')).status,404);
});

test('presentation migration pairs only a single active same-lesson slide PDF', async (t) => {
  const engine = new PGlite();
  t.after(() => engine.close());
  await engine.exec(`CREATE SCHEMA academy;
    CREATE TABLE academy.materials(id uuid PRIMARY KEY,lesson_id uuid NOT NULL,name text,mime_type text,archived_at timestamptz)`);
  const lesson = randomUUID();
  const otherLesson = randomUUID();
  const powerpoint = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  async function add(lessonId,name,mimeType,archived = false) {
    const id = randomUUID();
    await engine.query(`INSERT INTO academy.materials VALUES($1,$2,$3,$4,CASE WHEN $5 THEN now() END)`,
      [id,lessonId,name,mimeType,archived]);
    return id;
  }
  const sourceId = await add(lesson,'Deck.PPTX',powerpoint);
  const previewId = await add(lesson,'deck-slides.pdf','application/pdf');
  await add(otherLesson,'deck-slides.pdf','application/pdf');
  await add(lesson,'Deck-slides.pdf','application/pdf',true);
  await add(lesson,'Duplicate.pptx',powerpoint);
  await add(lesson,'Duplicate-slides.pdf','application/pdf');
  await add(lesson,'Duplicate-slides.pdf','application/pdf');
  await engine.exec(await readFile(new URL('../../../db/academy/020_presentation_previews.sql',import.meta.url),'utf8'));
  const { rows } = await engine.query('SELECT id,presentation_id FROM academy.materials WHERE presentation_id IS NOT NULL');
  assert.deepEqual(rows,[{ id:previewId,presentation_id:sourceId }]);
});
