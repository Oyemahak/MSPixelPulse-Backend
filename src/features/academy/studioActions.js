import { randomUUID } from 'node:crypto';
import { googleDrive } from '../../google/drive.js';
import { AcademyError, transaction } from './database.js';
import { requireCourse } from './courses.js';
import { validateLessonBlocks } from './lessonBlocks.js';
import { academyDriveStorage } from './materials.js';
import { publishQuiz } from './quizzes.js';
import { validateQuizQuestions } from './quizQuestions.js';
import { quizDraftInput, readableDraft, studioInput, validateStudioResult } from './studioContent.js';
import {
  approvedLessonPayload, descriptionDraftMessage, guidedLessonMessage, guidedQuizQuestions, lessonDraftMessage, slidesDraftMessage,
  validatedDescription, validatedLessonDraft, validatedSlides, validatedVisualsDraft, visualsDraftMessage,
} from './studioChatContent.js';
import { presentationPair } from './studioDocuments.js';
import { guidedDeckPair, validatedDeck } from './guidedDeck.js';
import { assetImages } from './guidedLearning.js';
import { isVisualAsset, visualAssetKeys } from './visualAssets.js';
import { studioContextText } from './studioContent.js';
import { generateStudioDraft, requireStaff, studioUuid } from './studioUsage.js';
import { actionView } from './studioChat.js';

const pptxType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const stale = () => new AcademyError(409, 'This content changed after the draft was prepared. Regenerate the draft to continue.');
const audit = (client, actor, courseId, action) => client.query(
  'INSERT INTO academy.audit_events(actor_id,course_id,action) VALUES($1,$2,$3)', [actor.id, courseId, action]);

async function ownAction(db, actor, id, lock = false) {
  requireStaff(actor);
  const { rows: [action] } = await db.query(
    `SELECT a.* FROM academy.ai_actions a JOIN academy.ai_conversations c ON c.id=a.conversation_id
     WHERE a.id=$1 AND a.actor_id=$2 AND c.deleted_at IS NULL${lock ? ' FOR UPDATE OF a' : ''}`, [studioUuid(id), actor.id]);
  if (!action) throw new AcademyError(404, 'Change not found.');
  return action;
}

async function editableCourse(db, actor, courseId, lock = false) {
  const course = await requireCourse(db, actor, courseId, { edit: true, lock });
  if (course.status === 'archived') throw new AcademyError(409, 'Reopen the course before changing its content.');
  return course;
}

async function lessonState(db, courseId, lessonId, lock = false) {
  const { rows: [lesson] } = await db.query(
    `SELECT l.id, l.module_id AS "moduleId", l.position, l.title, l.instructions AS text, l.instructions_html AS html,
       l.learning_blocks AS blocks, l.learning_blocks_version AS version, m.title AS "moduleTitle"
     FROM academy.lessons l JOIN academy.modules m ON m.id=l.module_id
     WHERE l.id=$1 AND m.course_id=$2${lock ? ' FOR UPDATE OF l' : ''}`, [lessonId, courseId]);
  if (!lesson) throw new AcademyError(404, 'That lesson is no longer in this course.');
  return lesson;
}

async function targetText(db, courseId, target, lock = false) {
  const course = target.kind === 'course';
  const table = { course: 'courses', module: 'modules', lesson: 'lessons' }[target.kind];
  if (!table) throw new AcademyError(400, 'Choose a course, module or lesson.');
  const scope = course ? 'id=$2' : target.kind === 'module' ? 'course_id=$2'
    : 'module_id IN (SELECT id FROM academy.modules WHERE course_id=$2)';
  const columns = target.kind === 'lesson' ? 'title' : 'title, description AS text, description_html AS html';
  const { rows: [row] } = await db.query(
    `SELECT ${columns} FROM academy.${table} WHERE id=$1 AND ${scope}${lock ? ' FOR UPDATE' : ''}`, [target.id, courseId]);
  if (!row) throw new AcademyError(404, 'That item is no longer in this course.');
  return { table, row };
}

async function currentQuiz(db, courseId, lessonId) {
  const { rows: [quiz] } = await db.query(
    `SELECT a.id AS "assignmentId", a.title, v.id AS "versionId", v.questions
     FROM academy.assignments a JOIN LATERAL (
       SELECT id, questions FROM academy.assignment_quiz_versions q WHERE q.assignment_id=a.id ORDER BY version DESC LIMIT 1) v ON true
     WHERE a.course_id=$1 AND a.lesson_id=$2 ORDER BY a.created_at, a.id LIMIT 1`, [courseId, lessonId]);
  return quiz ?? null;
}

async function currentDeck(db, lessonId) {
  const { rows: [deck] } = await db.query(
    `SELECT d.id AS "deckId", d.name, d.position, coalesce(d.version_group_id,d.id) AS "deckGroup",
       p.id AS "previewId", coalesce(p.version_group_id,p.id) AS "previewGroup"
     FROM academy.materials d LEFT JOIN academy.materials p ON p.presentation_id=d.id AND p.archived_at IS NULL
     WHERE d.lesson_id=$1 AND d.archived_at IS NULL AND d.mime_type=$2
     ORDER BY (p.id IS NULL), d.position NULLS LAST, d.created_at, d.id LIMIT 1`, [lessonId, pptxType]);
  return deck ?? null;
}

// ---- Prepare: build the draft a tutor reviews ----------------------------------------------

async function prepareAction(db, actor, id, body, provider, signal) {
  const action = await ownAction(db, actor, id);
  if (!['planned', 'ready', 'failed'].includes(action.state)) {
    throw new AcademyError(409, 'This change has already been applied or discarded.');
  }
  const instruction = body?.instruction == null ? action.instruction
    : String(body.instruction).slice(0, action.kind === 'guided_lesson' ? 1400 : 600).replace(/https?:\/\/\S+/gi, '').trim();
  const { kind, target } = action;
  const course = action.course_id ? await editableCourse(db, actor, action.course_id) : null;
  if (!course && kind !== 'create_course') throw new AcademyError(400, 'Choose a course for this change.');
  const draft = (input, options) => generateStudioDraft(db, actor, input, {
    courseId: action.course_id, requestKey: body?.requestKey, reuse: !body?.regenerate, signal, ...options,
  }, provider(options.method));
  let payload;
  let previous = null;
  let generationId = null;

  if (kind === 'add_module') {
    payload = { title: action.title };
  } else if (kind === 'rename') {
    const { row } = await targetText(db, course.id, target);
    previous = { title: row.title };
    payload = { title: action.title };
  } else if (kind === 'move_lesson') {
    const lesson = await lessonState(db, course.id, target.id);
    previous = { moduleId: lesson.moduleId, moduleTitle: lesson.moduleTitle };
    payload = { moduleId: target.destinationId, moduleTitle: target.destinationLabel };
  } else if (kind === 'archive_materials') {
    await lessonState(db, course.id, target.id);
    const { rows } = await db.query(
      `SELECT id, name, mime_type AS "mimeType" FROM academy.materials
       WHERE lesson_id=$1 AND archived_at IS NULL AND presentation_id IS NULL ORDER BY position NULLS LAST, created_at, id`, [target.id]);
    if (!rows.length) throw new AcademyError(409, 'This lesson has no files to archive.');
    payload = { materials: rows.map((file) => ({ ...file, selected: false })) };
  } else if (kind === 'describe') {
    const { row } = await targetText(db, course.id, target);
    previous = { text: row.text, html: row.html };
    const result = await draft({ instruction, kind: target.kind, title: row.title.slice(0, 160), current: (row.text || '').slice(0, 1500), course: course.title.slice(0, 160) },
      { kind: 'description', method: 'studioDescription', custom: { message: descriptionDraftMessage, parse: validatedDescription, problem: 'The description draft was incomplete. Try again.' } });
    payload = result.result;
    generationId = result.id;
  } else if (kind === 'guided_lesson') {
    // One request writes the slide plan and the quiz together, so every question is answered by a slide.
    const pictures = await assetImages(db);
    const icons = visualAssetKeys.filter((key) => pictures.has(key));
    const result = await draft({ course: course.title.slice(0, 160), lesson: action.title.slice(0, 150), taught: instruction, icons: (icons.length ? icons : visualAssetKeys).join(', ') },
      { kind: 'guided', method: 'studioGuidedLesson', custom: { message: guidedLessonMessage, parse: (value) => guidedLessonPayload(value, action, pictures),
        problem: 'The lesson draft was incomplete. Describe what was taught in a little more detail and try again.' } });
    payload = result.result;
    generationId = result.id;
  } else if (kind === 'create_course') {
    const input = studioInput({ title: action.title, topic: (instruction || action.title).slice(0, 180), moduleCount: target.count ?? 5,
      materials: ['outline', 'lesson'], tutorInstructions: instruction, audience: 'Adult beginners' });
    const result = await draft(input, { kind: 'studio', method: 'studioDraft' });
    payload = result.result;
    generationId = result.id;
  } else {
    const lesson = kind === 'add_lesson' ? null : await lessonState(db, course.id, target.id);
    const lessonInput = lesson && { title: lesson.title.slice(0, 160), text: (lesson.text || '').slice(0, 3200),
      blocks: lesson.blocks.map(({ type, title }) => ({ type, title })) };
    if (kind === 'improve_lesson' || kind === 'add_lesson') {
      const result = await draft({ instruction, course: course.title.slice(0, 160),
        ...(lesson ? { lesson: lessonInput } : { newLesson: action.title, module: String(target.label || '').slice(0, 160) }) },
      { kind: 'lesson', method: 'studioLesson', custom: { message: lessonDraftMessage,
        parse: (value) => validatedLessonDraft(value, 'studio-' + action.id.slice(0, 8)),
        problem: 'The lesson draft was incomplete. Try a narrower request.' } });
      payload = lesson ? result.result : { ...result.result, title: action.title };
      generationId = result.id;
      if (lesson) previous = { title: lesson.title, text: lesson.text, html: lesson.html, blocks: lesson.blocks, version: lesson.version };
    } else if (kind === 'lesson_visuals') {
      const result = await draft({ instruction, course: course.title.slice(0, 160), lesson: lessonInput },
        { kind: 'visuals', method: 'studioVisuals', custom: { message: visualsDraftMessage,
          parse: (value) => validatedVisualsDraft(value, 'visual-' + action.id.slice(0, 8)),
          problem: 'The visual draft was incomplete. Try a more specific diagram or walkthrough.' } });
      payload = result.result;
      generationId = result.id;
      previous = { version: lesson.version, count: lesson.blocks.length };
    } else if (kind === 'quiz') {
      const existing = await currentQuiz(db, course.id, lesson.id);
      const result = await draft({ ...quizDraftInput(lesson.title, { title: lesson.title, instructions: lesson.text }),
        ...(instruction && { prompt: instruction, mode: 'quiz' }) }, { kind: 'quiz', method: 'quizDraft' });
      payload = { questions: result.result.questions, assignmentId: existing?.assignmentId ?? null,
        title: existing?.title ?? (lesson.title.slice(0, 150) + ' quiz') };
      generationId = result.id;
      previous = existing ? { versionId: existing.versionId, questions: existing.questions } : null;
    } else if (kind === 'presentation') {
      const deck = await currentDeck(db, lesson.id);
      const result = await draft({ instruction, course: course.title.slice(0, 160), lesson: lessonInput },
        { kind: 'slides', method: 'studioSlides', custom: { message: slidesDraftMessage, parse: validatedSlides,
          problem: 'The presentation draft was incomplete. Try a narrower topic.' } });
      payload = result.result;
      generationId = result.id;
      previous = deck ? { deckId: deck.deckId, previewId: deck.previewId, name: deck.name } : null;
    } else {
      throw new AcademyError(400, 'This change is not supported.');
    }
  }
  const { rows: [saved] } = await db.query(
    `UPDATE academy.ai_actions SET state='ready', payload=$2, previous=$3, instruction=$4, prepared_at=now(),
       generation_id=coalesce($5,generation_id) WHERE id=$1 AND state IN ('planned','ready','failed') RETURNING *`,
    [action.id, JSON.stringify(payload), previous ? JSON.stringify(previous) : null, instruction, generationId]);
  if (!saved) throw new AcademyError(409, 'This change has already been applied or discarded.');
  return actionView(saved);
}

// ---- Edit a prepared draft -----------------------------------------------------------------

// A guided lesson draft: a slide plan the deck engine can draw and five to eight quiz questions.
function guidedLessonPayload(value, action, pictures) {
  const usable = (key) => pictures.has(key) || (!pictures.size && isVisualAsset(key));
  const deck = validatedDeck({ title: studioContextText(value?.title, 120) || action.title, slides: value?.slides }, usable);
  return {
    title: deck.title, intro: studioContextText(value?.intro, 400), deck,
    questions: validateQuizQuestions(guidedQuizQuestions(value?.questions, (index) => `guided-${action.id.slice(0, 8)}-${index + 1}`)),
  };
}

function reviewedPayload(action, payload) {
  const current = action.payload;
  switch (action.kind) {
    case 'add_module':
    case 'rename': {
      const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
      if (!title || title.length > 160) throw new AcademyError(400, 'Enter a title of up to 160 characters.');
      return { ...current, title };
    }
    case 'describe': return validatedDescription(payload);
    case 'add_lesson':
    case 'improve_lesson': return approvedLessonPayload(payload, 'studio-' + action.id.slice(0, 8));
    case 'lesson_visuals': {
      if (!Array.isArray(payload?.blocks) || !payload.blocks.length || payload.blocks.length > 6) {
        throw new AcademyError(400, 'Keep one to six visual blocks.');
      }
      return { blocks: validateLessonBlocks(payload.blocks.map((block, index) => ({ ...block, id: `visual-${action.id.slice(0, 8)}-${index + 1}` }))) };
    }
    case 'quiz': return { ...current, questions: validateQuizQuestions(payload?.questions) };
    case 'presentation': return validatedSlides(payload);
    case 'guided_lesson': {
      const title = studioContextText(payload?.title, 120), intro = studioContextText(payload?.intro, 400);
      if (!title) throw new AcademyError(400, 'Enter the lesson name.');
      return { ...current, title, intro, deck: validatedDeck({ ...(payload?.deck ?? current.deck), title }),
        questions: validateQuizQuestions(payload?.questions ?? current.questions) };
    }
    case 'create_course': return validateStudioResult(payload);
    case 'archive_materials': {
      const chosen = new Set(Array.isArray(payload?.selected) ? payload.selected : []);
      return { materials: current.materials.map((file) => ({ ...file, selected: chosen.has(file.id) })) };
    }
    default: throw new AcademyError(400, 'This change cannot be edited.');
  }
}

async function editAction(db, actor, id, body) {
  return transaction(db, async (client) => {
    const action = await ownAction(client, actor, id, true);
    if (action.state !== 'ready') throw new AcademyError(409, 'Only a prepared draft can be edited.');
    const { rows: [saved] } = await client.query('UPDATE academy.ai_actions SET payload=$2 WHERE id=$1 RETURNING *',
      [action.id, JSON.stringify(reviewedPayload(action, body?.payload))]);
    return actionView(saved);
  });
}

// ---- Apply and restore ---------------------------------------------------------------------

async function writeLesson(client, lesson, { title, text, html = null, blocks }) {
  const { rows: [saved] } = await client.query(
    `UPDATE academy.lessons SET title=$2, instructions=$3, instructions_html=$4, learning_blocks=$5,
       learning_blocks_version=learning_blocks_version+1 WHERE id=$1 RETURNING learning_blocks_version AS version`,
    [lesson.id, title, text, html, JSON.stringify(blocks)]);
  return saved.version;
}

async function moveLesson(client, lessonId, moduleId, courseId) {
  const { rows: [module] } = await client.query(
    `SELECT m.id, coalesce(max(l.position),0)+1 AS position FROM academy.modules m
     LEFT JOIN academy.lessons l ON l.module_id=m.id WHERE m.id=$1 AND m.course_id=$2 GROUP BY m.id`, [moduleId, courseId]);
  if (!module) throw new AcademyError(404, 'That module is no longer in this course.');
  await client.query('UPDATE academy.lessons SET module_id=$2, position=$3 WHERE id=$1', [lessonId, module.id, module.position]);
}

const executors = {
  async add_module(client, action) {
    const { rows: [module] } = await client.query(
      `INSERT INTO academy.modules(course_id,title,position)
       SELECT $1,$2,coalesce(max(position),0)+1 FROM academy.modules WHERE course_id=$1 RETURNING id`,
      [action.course_id, action.payload.title]);
    return { moduleId: module.id };
  },
  async add_lesson(client, action) {
    const { title, text, blocks } = approvedLessonPayload(action.payload, 'studio-' + action.id.slice(0, 8));
    const { rows: [lesson] } = await client.query(
      `INSERT INTO academy.lessons(module_id,title,instructions,position,learning_blocks,learning_blocks_version)
       SELECT m.id,$3,$4,coalesce(max(l.position),0)+1,$5,1 FROM academy.modules m
       LEFT JOIN academy.lessons l ON l.module_id=m.id WHERE m.id=$1 AND m.course_id=$2 GROUP BY m.id RETURNING id`,
      [action.target.id, action.course_id, title, text, JSON.stringify(blocks)]);
    if (!lesson) throw new AcademyError(404, 'That module is no longer in this course.');
    return { lessonId: lesson.id };
  },
  async improve_lesson(client, action) {
    const lesson = await lessonState(client, action.course_id, action.target.id, true);
    const { previous } = action;
    if (lesson.version !== previous.version || lesson.title !== previous.title || lesson.text !== previous.text) throw stale();
    const version = await writeLesson(client, lesson, approvedLessonPayload(action.payload, 'studio-' + action.id.slice(0, 8)));
    return { lessonId: lesson.id, version };
  },
  async lesson_visuals(client, action) {
    const lesson = await lessonState(client, action.course_id, action.target.id, true);
    if (lesson.version !== action.previous.version) throw stale();
    if (lesson.blocks.length + action.payload.blocks.length > 20) {
      throw new AcademyError(409, 'This lesson is nearly full. Remove unused blocks or choose another lesson.');
    }
    const blocks = validateLessonBlocks([...lesson.blocks, ...action.payload.blocks]);
    const version = await writeLesson(client, lesson, { title: lesson.title, text: lesson.text, html: lesson.html, blocks });
    return { lessonId: lesson.id, version, blockIds: action.payload.blocks.map(({ id }) => id) };
  },
  async quiz(client, action, actor) {
    const { questions, title } = action.payload;
    const lesson = await lessonState(client, action.course_id, action.target.id);
    const existing = await currentQuiz(client, action.course_id, lesson.id);
    if ((existing?.versionId ?? null) !== (action.previous?.versionId ?? null)) throw stale();
    let assignmentId = existing?.assignmentId;
    if (!assignmentId) {
      const { rows: [created] } = await client.query(
        `INSERT INTO academy.assignments(course_id,title,instructions,max_marks,lesson_id) VALUES($1,$2,$3,100,$4) RETURNING id`,
        [action.course_id, title, 'Answer the ten questions. You can try again after you see your feedback.', lesson.id]);
      assignmentId = created.id;
    }
    // A new quiz version is stored beside earlier ones, so previous attempts keep their own questions and grades.
    const quiz = await publishQuiz(client, actor, action.course_id, assignmentId, { questions, versionId: existing?.versionId ?? null });
    return { assignmentId, versionId: quiz.id };
  },
  async rename(client, action) {
    const { table, row } = await targetText(client, action.course_id, action.target, true);
    if (row.title !== action.previous.title) throw stale();
    await client.query(`UPDATE academy.${table} SET title=$2 WHERE id=$1`, [action.target.id, action.payload.title]);
    return {};
  },
  async describe(client, action) {
    const { table, row } = await targetText(client, action.course_id, action.target, true);
    if (row.text !== action.previous.text) throw stale();
    await client.query(`UPDATE academy.${table} SET description=$2, description_html=NULL WHERE id=$1`, [action.target.id, action.payload.text]);
    return {};
  },
  async move_lesson(client, action) {
    const lesson = await lessonState(client, action.course_id, action.target.id, true);
    if (lesson.moduleId !== action.previous.moduleId) throw stale();
    await moveLesson(client, lesson.id, action.payload.moduleId, action.course_id);
    return {};
  },
  async archive_materials(client, action) {
    const ids = action.payload.materials.filter(({ selected }) => selected).map(({ id }) => id);
    if (!ids.length) throw new AcademyError(400, 'Choose at least one file to archive.');
    const { rows } = await client.query(
      `UPDATE academy.materials SET archived_at=now() WHERE lesson_id=$1 AND archived_at IS NULL
       AND (id=ANY($2::uuid[]) OR presentation_id=ANY($2::uuid[])) RETURNING id`, [action.target.id, ids]);
    if (rows.length < ids.length) throw stale();
    return { archived: rows.map(({ id }) => id) };
  },
  async create_course(client, action, actor) {
    const draft = validateStudioResult(action.payload);
    const stem = draft.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 120).replace(/-$/, '') || 'academy-course';
    const { rows: [course] } = await client.query(
      `INSERT INTO academy.courses(title,slug,description,estimated_minutes,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id`,
      [draft.title, stem + '-' + action.id.slice(0, 8), draft.description, draft.modules.length * 60, actor.id]);
    for (const [index, module] of draft.modules.entries()) {
      const { rows: [unit] } = await client.query(
        'INSERT INTO academy.modules(course_id,position,title) VALUES($1,$2,$3) RETURNING id', [course.id, index + 1, module.title]);
      const text = readableDraft(module);
      if (text) {
        await client.query('INSERT INTO academy.lessons(module_id,position,title,instructions) VALUES($1,1,$2,$3)',
          [unit.id, module.title, text.slice(0, 20000)]);
      }
    }
    await client.query('UPDATE academy.ai_conversations SET course_id=$2, context=$3 WHERE id=$1', [action.conversation_id, course.id, '{}']);
    return { courseId: course.id };
  },
};

const restorers = {
  async improve_lesson(client, action) {
    const lesson = await lessonState(client, action.course_id, action.target.id, true);
    if (lesson.version !== action.outcome.version) throw stale();
    await writeLesson(client, lesson, action.previous);
  },
  async lesson_visuals(client, action) {
    const lesson = await lessonState(client, action.course_id, action.target.id, true);
    if (lesson.version !== action.outcome.version) throw stale();
    const added = new Set(action.outcome.blockIds);
    await writeLesson(client, lesson, { title: lesson.title, text: lesson.text, html: lesson.html,
      blocks: lesson.blocks.filter(({ id }) => !added.has(id)) });
  },
  async quiz(client, action, actor) {
    // Restoring republishes the earlier questions as a new version. Attempts on either version are untouched.
    await publishQuiz(client, actor, action.course_id, action.outcome.assignmentId,
      { questions: action.previous.questions, versionId: action.outcome.versionId });
  },
  async rename(client, action) {
    const { table, row } = await targetText(client, action.course_id, action.target, true);
    if (row.title !== action.payload.title) throw stale();
    await client.query(`UPDATE academy.${table} SET title=$2 WHERE id=$1`, [action.target.id, action.previous.title]);
  },
  async describe(client, action) {
    const { table, row } = await targetText(client, action.course_id, action.target, true);
    if (row.text !== action.payload.text) throw stale();
    await client.query(`UPDATE academy.${table} SET description=$2, description_html=$3 WHERE id=$1`,
      [action.target.id, action.previous.text, action.previous.html]);
  },
  async move_lesson(client, action) {
    const lesson = await lessonState(client, action.course_id, action.target.id, true);
    if (lesson.moduleId !== action.payload.moduleId) throw stale();
    await moveLesson(client, lesson.id, action.previous.moduleId, action.course_id);
  },
  async archive_materials(client, action) {
    try {
      await client.query('SAVEPOINT restore_files');
      await client.query('UPDATE academy.materials SET archived_at=NULL WHERE lesson_id=$1 AND id=ANY($2::uuid[])',
        [action.target.id, action.outcome.archived]);
    } catch (error) {
      if (error.code !== '23505') throw error;
      await client.query('ROLLBACK TO SAVEPOINT restore_files');
      throw new AcademyError(409, 'A newer version of one of these files is active. Restore it from the lesson\'s file archive.');
    }
  },
  async presentation(client, action) {
    const { deckId, previewId } = action.outcome;
    const { rows } = await client.query(
      'UPDATE academy.materials SET archived_at=now() WHERE lesson_id=$1 AND id=ANY($2::uuid[]) AND archived_at IS NULL RETURNING id',
      [action.target.id, [deckId, previewId]]);
    if (rows.length !== 2) throw stale();
    const former = [action.previous?.deckId, action.previous?.previewId].filter(Boolean);
    if (former.length) {
      await client.query('UPDATE academy.materials SET archived_at=NULL WHERE lesson_id=$1 AND id=ANY($2::uuid[])', [action.target.id, former]);
    }
  },
};

// The deck and its preview are uploaded first, then swapped in one transaction so students never
// see a new PowerPoint beside an old preview, or the reverse.
async function applyPresentation(db, actor, action, drive) {
  const course = await editableCourse(db, actor, action.course_id);
  const files = await presentationPair(course.title, validatedSlides(action.payload));
  const upload = drive?.upload ?? ((file) => googleDrive.uploadFile(file));
  const parentId = await (drive?.folder ?? academyDriveStorage.folder)();
  const ids = { deck: randomUUID(), preview: randomUUID() };
  const uploaded = [];
  try {
    for (const key of ['deck', 'preview']) {
      const remote = await upload({ name: files[key].name, parentId, buffer: files[key].buffer, mimeType: files[key].mimeType,
        appProperties: { academyMaterialId: ids[key], academyActionId: action.id } });
      uploaded.push(remote.id);
    }
    return await transaction(db, async (client) => {
      const locked = await ownAction(client, actor, action.id, true);
      if (locked.state === 'applied') return { view: actionView(locked), reused: true };
      if (locked.state !== 'ready') throw new AcademyError(409, 'This change cannot be applied in its current state.');
      await editableCourse(client, actor, action.course_id, true);
      await lessonState(client, action.course_id, action.target.id, true);
      const current = await currentDeck(client, action.target.id);
      if ((current?.deckId ?? null) !== (action.previous?.deckId ?? null) || (current?.previewId ?? null) !== (action.previous?.previewId ?? null)) throw stale();
      if (current) {
        await client.query('UPDATE academy.materials SET archived_at=now() WHERE id=ANY($1::uuid[])',
          [[current.deckId, current.previewId].filter(Boolean)]);
      }
      const insert = `INSERT INTO academy.materials(id,lesson_id,drive_file_id,name,mime_type,size_bytes,uploaded_by,position,version_group_id,presentation_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`;
      await client.query(insert, [ids.deck, action.target.id, uploaded[0], files.deck.name, files.deck.mimeType,
        files.deck.buffer.length, actor.id, current?.position ?? null, current?.deckGroup ?? null, null]);
      await client.query(insert, [ids.preview, action.target.id, uploaded[1], files.preview.name, files.preview.mimeType,
        files.preview.buffer.length, actor.id, null, current?.previewGroup ?? null, ids.deck]);
      const outcome = { deckId: ids.deck, previewId: ids.preview, slides: action.payload.slides.length + 1 };
      const { rows: [saved] } = await client.query(
        `UPDATE academy.ai_actions SET state='applied', applied_at=now(), outcome=$2 WHERE id=$1 RETURNING *`, [action.id, JSON.stringify(outcome)]);
      await audit(client, actor, action.course_id, 'ai.presentation.replaced');
      return { view: actionView(saved) };
    }).then((result) => {
      if (result.reused) throw Object.assign(new Error('reused'), { reused: result.view });
      return result.view;
    });
  } catch (error) {
    const remove = drive?.remove ?? ((fileId) => googleDrive.deleteFile(fileId));
    await Promise.all(uploaded.map((fileId) => Promise.resolve(remove(fileId)).catch(() => {})));
    if (error.reused) return error.reused;
    throw error;
  }
}

// Creates the lesson as a private draft with its deck, slide preview and quiz in one step.
// The lesson is not visible to students until the tutor releases it.
async function applyGuidedLesson(db, actor, action, drive) {
  await editableCourse(db, actor, action.course_id);
  const { title, intro, deck, questions } = action.payload;
  const files = await guidedDeckPair(deck, await assetImages(db));
  const upload = drive?.upload ?? ((file) => googleDrive.uploadFile(file));
  const parentId = await (drive?.folder ?? academyDriveStorage.folder)();
  const ids = { deck: randomUUID(), preview: randomUUID() };
  const uploaded = [];
  try {
    for (const key of ['deck', 'preview']) {
      const remote = await upload({ name: files[key].name, parentId, buffer: files[key].buffer, mimeType: files[key].mimeType,
        appProperties: { academyMaterialId: ids[key], academyActionId: action.id } });
      uploaded.push(remote.id);
    }
    const view = await transaction(db, async (client) => {
      const locked = await ownAction(client, actor, action.id, true);
      if (locked.state === 'applied') return { reused: actionView(locked) };
      if (locked.state !== 'ready') throw new AcademyError(409, 'This change cannot be applied in its current state.');
      await editableCourse(client, actor, action.course_id, true);
      const { rows: [module] } = await client.query(
        `INSERT INTO academy.modules(course_id,title,position)
         SELECT $1,$2,coalesce(max(position),0)+1 FROM academy.modules WHERE course_id=$1 RETURNING id`, [action.course_id, title.slice(0, 160)]);
      const { rows: [lesson] } = await client.query(
        `INSERT INTO academy.lessons(module_id,title,instructions,position,released) VALUES($1,$2,$3,1,false) RETURNING id`,
        [module.id, title.slice(0, 160), intro || 'A short revision of what we learned together.']);
      const insert = `INSERT INTO academy.materials(id,lesson_id,drive_file_id,name,mime_type,size_bytes,uploaded_by,presentation_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`;
      await client.query(insert, [ids.deck, lesson.id, uploaded[0], files.deck.name, files.deck.mimeType, files.deck.buffer.length, actor.id, null]);
      await client.query(insert, [ids.preview, lesson.id, uploaded[1], files.preview.name, files.preview.mimeType, files.preview.buffer.length, actor.id, ids.deck]);
      const { rows: [assignment] } = await client.query(
        `INSERT INTO academy.assignments(course_id,title,instructions,max_marks,lesson_id) VALUES($1,$2,$3,100,$4) RETURNING id`,
        [action.course_id, (title.slice(0, 140) + ' — quick quiz'), 'A few friendly questions about what we learned. Take your time.', lesson.id]);
      const quiz = await publishQuiz(client, actor, action.course_id, assignment.id, { questions, versionId: null });
      const outcome = { moduleId: module.id, lessonId: lesson.id, deckId: ids.deck, previewId: ids.preview, assignmentId: assignment.id, versionId: quiz.id, slides: files.slideCount, released: false };
      const { rows: [saved] } = await client.query(
        `UPDATE academy.ai_actions SET state='applied', applied_at=now(), outcome=$2 WHERE id=$1 RETURNING *`, [action.id, JSON.stringify(outcome)]);
      await audit(client, actor, action.course_id, 'ai.guided_lesson.created');
      return { view: actionView(saved) };
    });
    if (view.reused) throw Object.assign(new Error('reused'), { reused: view.reused });
    return view.view;
  } catch (error) {
    const remove = drive?.remove ?? ((fileId) => googleDrive.deleteFile(fileId));
    await Promise.all(uploaded.map((fileId) => Promise.resolve(remove(fileId)).catch(() => {})));
    if (error.reused) return error.reused;
    throw error;
  }
}

async function changeAction(db, actor, id, body, restore, drive) {
  if (body?.confirm !== true) throw new AcademyError(400, 'Review the change and confirm before continuing.');
  const preview = await ownAction(db, actor, id);
  if (!restore && preview.kind === 'presentation' && preview.state === 'ready') return applyPresentation(db, actor, preview, drive);
  if (!restore && preview.kind === 'guided_lesson' && preview.state === 'ready') return applyGuidedLesson(db, actor, preview, drive);
  return transaction(db, async (client) => {
    const action = await ownAction(client, actor, id, true);
    const next = restore ? 'restored' : 'applied';
    if (action.state === next) return actionView(action);
    if (action.state !== (restore ? 'applied' : 'ready')) throw new AcademyError(409, 'This change cannot be applied in its current state.');
    const run = (restore ? restorers : executors)[action.kind];
    if (!run || (restore && action.kind === 'quiz' && !action.previous)) {
      throw new AcademyError(409, 'This change cannot be undone here. Edit the course directly instead.');
    }
    if (action.course_id) await editableCourse(client, actor, action.course_id, true);
    else requireStaff(actor);
    const outcome = await run(client, action, actor);
    const { rows: [saved] } = await client.query(
      `UPDATE academy.ai_actions SET state=$2, ${restore ? 'restored_at' : 'applied_at'}=now(),
         outcome=coalesce($3,outcome), course_id=coalesce($4,course_id) WHERE id=$1 RETURNING *`,
      [action.id, next, restore ? null : JSON.stringify(outcome ?? {}), outcome?.courseId ?? null]);
    await audit(client, actor, saved.course_id, restore ? 'ai.action.restored' : 'ai.action.applied');
    return actionView(saved);
  });
}

export function registerStudioActions(router, database, handle, provider, stopSignal, drive) {
  router.post('/studio/actions/:id/prepare', handle(async (req, res) => {
    res.json({ action: await prepareAction(database(), req.academyActor, req.params.id, req.body, provider, stopSignal(req, res)) });
  }));
  router.put('/studio/actions/:id', handle(async (req, res) => {
    res.json({ action: await editAction(database(), req.academyActor, req.params.id, req.body) });
  }));
  for (const verb of ['apply', 'restore']) {
    router.post('/studio/actions/:id/' + verb, handle(async (req, res) => {
      res.json({ action: await changeAction(database(), req.academyActor, req.params.id, req.body, verb === 'restore', drive) });
    }));
  }
  router.post('/studio/actions/:id/discard', handle(async (req, res) => {
    const db = database();
    const action = await ownAction(db, req.academyActor, req.params.id);
    const { rows: [saved] } = await db.query(
      `UPDATE academy.ai_actions SET state='discarded' WHERE id=$1 AND state IN ('planned','ready','failed') RETURNING *`, [action.id]);
    if (!saved) throw new AcademyError(409, 'This change has already been applied.');
    res.json({ action: actionView(saved) });
  }));
}
