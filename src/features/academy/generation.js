import { randomUUID } from 'node:crypto';
import { AcademyError, transaction } from './database.js';
import { requireCourse } from './courses.js';
import { requireLesson } from './content.js';
import { googleDrive } from '../../google/drive.js';
import { academyDriveStorage } from './materials.js';
import { academyModels, checkClaude, claudeConfigured } from './claude.js';
import { quizDraftInput, studioInput, studioPromptInput, validateStudioResult, readableDraft } from './studioContent.js';
import { requireStaff, studioSettings, studioUsage, studioUuid, generateStudioDraft, updateStudioSettings } from './studioUsage.js';
import { studioFile } from './studioDocuments.js';
import { registerStudioProposals } from './studioProposals.js';
import { registerStudioVisuals } from './studioVisuals.js';
import { resolveStudioContext } from './studioContext.js';

async function savedGeneration(db, actor, id) {
  requireStaff(actor);
  const { rows: [job] } = await db.query(
    "SELECT * FROM academy.ai_generations WHERE id=$1 AND actor_id=$2 AND status='succeeded' AND kind='studio'",
    [studioUuid(id), actor.id]);
  if (!job) throw new AcademyError(404, 'Draft not found.');
  if (job.course_id) await requireCourse(db, actor, job.course_id, { edit: true });
  return job;
}

async function applyDraft(db, actor, id, body) {
  const draft = validateStudioResult(body?.draft);
  if (!Number.isInteger(body?.estimatedMinutes) || body.estimatedMinutes < 15 || body.estimatedMinutes > 12000) {
    throw new AcademyError(400, 'Set a planned duration for the course.');
  }
  return transaction(db, async (client) => {
    const existing = await savedGeneration(client, actor, id);
    const { rows: [job] } = await client.query('SELECT saved_course_id FROM academy.ai_generations WHERE id=$1 FOR UPDATE', [existing.id]);
    if (job.saved_course_id) return requireCourse(client, actor, job.saved_course_id, { edit: true });
    const stem = draft.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 120).replace(/-$/, '') || 'academy-course';
    const slug = stem + '-' + existing.id.slice(0, 8);
    const { rows: [course] } = await client.query(
      `INSERT INTO academy.courses(title,slug,description,estimated_minutes,created_by)
       VALUES($1,$2,$3,$4,$5) RETURNING id,title,slug,status,description,visibility`,
      [draft.title, slug, draft.description, body.estimatedMinutes, actor.id]);
    for (const [index, module] of draft.modules.entries()) {
      const { rows: [unit] } = await client.query(
        'INSERT INTO academy.modules(course_id,position,title) VALUES($1,$2,$3) RETURNING id',
        [course.id, index + 1, module.title]);
      const lessonText = readableDraft(module);
      if (!lessonText) continue;
      const { rows: [lesson] } = await client.query(
        'INSERT INTO academy.lessons(module_id,position,title,instructions) VALUES($1,1,$2,$3) RETURNING id',
        [unit.id, module.title, lessonText]);
      const notes = [module.tutorNotes, module.assignment && 'Practice ideas\n' + module.assignment].filter(Boolean).join('\n\n');
      await client.query(
        'INSERT INTO academy.lesson_teaching_notes(lesson_id,notes,criteria,quiz,revision_script) VALUES($1,$2,$3,$4,$5)',
        [lesson.id, notes, JSON.stringify(module.criteria), JSON.stringify(module.quiz), module.revisionScript]);
    }
    await client.query('UPDATE academy.ai_generations SET saved_course_id=$2,result=$3 WHERE id=$1', [id, course.id, JSON.stringify(draft)]);
    await client.query("INSERT INTO academy.audit_events(actor_id,course_id,action) VALUES($1,$2,'ai.course.saved')", [actor.id, course.id]);
    return course;
  });
}

async function attachGenerated(db, actor, job, request, file) {
  const { courseId, lessonId, moduleIndex, format } = request;
  return transaction(db, async (client) => {
    const course = await requireCourse(client, actor, courseId, { edit: true, lock: true });
    if (course.status === 'archived') throw new AcademyError(409, 'Reopen the course before adding materials.');
    await requireLesson(client, courseId, lessonId);
    const keys = [job.id, lessonId, moduleIndex, format];
    const { rows: [previous] } = await client.query(
      'SELECT material_id AS id FROM academy.ai_files WHERE generation_id=$1 AND lesson_id=$2 AND module_index=$3 AND format=$4', keys);
    if (previous) return previous;
    const id = randomUUID();
    const remote = await googleDrive.uploadFile({
      name: file.name, parentId: await academyDriveStorage.folder(), buffer: file.buffer,
      mimeType: file.mimeType, appProperties: { academyMaterialId: id, academyGenerationId: job.id },
    });
    try {
      await client.query(
        'INSERT INTO academy.materials(id,lesson_id,drive_file_id,name,mime_type,size_bytes,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [id, lessonId, remote.id, file.name, file.mimeType, file.buffer.length, actor.id]);
      await client.query('INSERT INTO academy.ai_files(generation_id,lesson_id,module_index,format,material_id) VALUES($1,$2,$3,$4,$5)', [...keys, id]);
      await client.query("INSERT INTO academy.audit_events(actor_id,course_id,action) VALUES($1,$2,'ai.material.attached')", [actor.id, courseId]);
    } catch (error) {
      await googleDrive.deleteFile(remote.id).catch(() => {});
      throw error;
    }
    return { id };
  });
}

export function registerGeneration(router, database, handle, generator) {
  registerStudioProposals(router, database, handle, savedGeneration);
  registerStudioVisuals(router, database, handle);
  const fixtureProvider = (method) => generator?.[method] && {
    ready: () => generator.ready(), generate: (message) => generator[method](message),
  };
  router.get('/courses/:courseId/draft-tools', handle(async (req, res) => {
    const db = database();
    await requireCourse(db, req.academyActor, req.params.courseId, { edit: true });
    const { enabled, model } = await studioSettings(db);
    res.json({ claude: enabled && (generator ? generator.ready() : claudeConfigured(model)) });
  }));
  router.post('/courses/:courseId/generate-lesson', handle(async (req, res) => {
    const db = database();
    const actor = req.academyActor;
    const course = await requireCourse(db, actor, req.params.courseId, { edit: true });
    if (course.status === 'archived') throw new AcademyError(409, 'Reopen this course to draft a lesson.');
    const input = studioInput({ topic: req.body?.topic });
    if (!input.topic || input.topic.length > 160) throw new AcademyError(400, 'Enter a lesson topic up to 160 characters.');
    const fixtureProvider = generator && {
      ready: () => generator.ready(),
      generate: async () => ({ usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: await generator.draft(input.topic) }] }),
    };
    const { result } = await generateStudioDraft(db, actor, input, {
      courseId: course.id, kind: 'lesson-text', reuse: false,
    }, fixtureProvider);
    res.json(result);
  }));
  router.post('/courses/:courseId/draft-quiz', handle(async (req, res) => {
    const db = database();
    const actor = req.academyActor;
    const course = await requireCourse(db, actor, req.params.courseId, { edit: true });
    if (course.status === 'archived') throw new AcademyError(409, 'Reopen this course to draft a quiz.');
    const context = req.body?.context ? await resolveStudioContext(db, actor, course.id, req.body.context) : null;
    const request = req.body?.prompt != null ? studioPromptInput(req.body, context) : null;
    let lesson;
    if (context) {
      lesson = { title: context.title, instructions: context.source };
    } else if (req.body?.lessonId) {
      const { id } = await requireLesson(db, course.id, req.body.lessonId);
      const { rows: [selected] } = await db.query('SELECT title,instructions FROM academy.lessons WHERE id=$1', [id]);
      lesson = selected;
    }
    const input = quizDraftInput(req.body?.topic || (request && !lesson ? request.prompt.slice(0, 160) : ''), lesson);
    res.json(await generateStudioDraft(db, actor, request ? { ...input, ...request } : input, {
      courseId: course.id, kind: 'quiz', requestKey: req.body?.requestKey, reuse: !req.body?.regenerate,
    }, fixtureProvider('quizDraft')));
  }));
  router.get('/studio/status', handle(async (req, res) => {
    requireStaff(req.academyActor);
    const settings = await studioSettings(database());
    res.json({ enabled: settings.enabled && (generator?.studioDraft ? generator.ready() : claudeConfigured(settings.model)), model: settings.model });
  }));
  for (const [path, kind, method] of [['brief', 'brief', 'studioBrief'], ['visuals', 'visual', 'studioVisual']]) {
    router.post(`/studio/${path}`, handle(async (req, res) => {
      const db = database();
      const actor = req.academyActor;
      requireStaff(actor);
      const courseId = req.body?.courseId || null;
      const context = await resolveStudioContext(db, actor, courseId, req.body?.context);
      const input = studioPromptInput(req.body, context);
      res.json(await generateStudioDraft(db, actor, input, {
        courseId, kind, requestKey: req.body?.requestKey, reuse: !req.body?.regenerate,
      }, fixtureProvider(method)));
    }));
  }
  router.post('/studio/generate', handle(async (req, res) => {
    const db = database();
    const actor = req.academyActor;
    requireStaff(actor);
    const courseId = req.body?.courseId || null;
    const context = await resolveStudioContext(db, actor, courseId, req.body?.context);
    const request = req.body?.prompt != null ? studioPromptInput(req.body, context) : null;
    const input = studioInput({ ...req.body, title: req.body?.title || (request && context?.title),
      topic: req.body?.topic || request?.prompt.slice(0, 180) });
    res.json(await generateStudioDraft(db, actor, request ? { ...input, ...request } : input,
      { courseId, requestKey: req.body?.requestKey, reuse: !req.body?.regenerate }, fixtureProvider('studioDraft')));
  }));
  router.post('/studio/drafts/:id/save', handle(async (req, res) => {
    res.status(201).json({ course: await applyDraft(database(), req.academyActor, req.params.id, req.body) });
  }));
  router.post('/studio/drafts/:id/export', handle(async (req, res) => {
    const job = await savedGeneration(database(), req.academyActor, req.params.id);
    const draft = req.body?.draft ? validateStudioResult(req.body.draft) : job.result;
    const file = await studioFile(draft, req.body?.moduleIndex, req.body?.format);
    res.attachment(file.name).type(file.mimeType).send(file.buffer);
  }));
  router.post('/studio/drafts/:id/attach', handle(async (req, res) => {
    const db = database();
    const actor = req.academyActor;
    const job = await savedGeneration(db, actor, req.params.id);
    const draft = req.body?.draft ? validateStudioResult(req.body.draft) : job.result;
    const file = await studioFile(draft, req.body?.moduleIndex, req.body?.format);
    res.status(201).json(await attachGenerated(db, actor, job, req.body, file));
  }));
  router.get('/studio/settings', handle(async (req, res) => {
    const db = database();
    const usage = await studioUsage(db, req.academyActor);
    const settings = await studioSettings(db);
    res.json({ settings, usage, configured: claudeConfigured(settings.model), models: Object.entries(academyModels).map(([id, model]) => ({ id, label: model.label })) });
  }));
  router.put('/studio/settings', handle(async (req, res) => {
    res.json({ settings: await updateStudioSettings(database(), req.academyActor, req.body) });
  }));
  router.post('/studio/settings/check', handle(async (req, res) => {
    requireStaff(req.academyActor, true);
    const { model } = await studioSettings(database());
    res.json({ ...(await checkClaude(model)), model });
  }));
}
