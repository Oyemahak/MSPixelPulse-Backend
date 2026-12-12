import { randomUUID } from 'node:crypto';
import { AcademyError, transaction } from './database.js';
import { requireCourse } from './courses.js';
import { resolveStudioContext } from './studioContext.js';
import { studioContextText } from './studioContent.js';
import { planMessage, studioModes, validatedPlan, destructiveKinds, generatedKinds } from './studioChatContent.js';
import { generateStudioDraft, requireStaff, studioUuid } from './studioUsage.js';
import { registerStudioActions } from './studioActions.js';
import { imageGenerationStatus, visualAssets } from './visualAssets.js';

const pptxType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const restorable = new Set(['improve_lesson', 'lesson_visuals', 'quiz', 'presentation', 'rename', 'describe', 'move_lesson', 'archive_materials']);

export function actionView(row) {
  return {
    id: row.id, messageId: row.message_id, courseId: row.course_id, kind: row.kind, title: row.title,
    instruction: row.instruction, target: row.target, state: row.state, payload: row.payload,
    previous: row.previous, outcome: row.outcome,
    needsDraft: generatedKinds.has(row.kind), destructive: destructiveKinds.has(row.kind) && Boolean(row.previous),
    canRestore: row.state === 'applied' && restorable.has(row.kind) && !(row.kind === 'quiz' && !row.previous),
  };
}

const conversationView = (row) => ({
  id: row.id, title: row.title, courseId: row.course_id, context: row.context, updatedAt: row.updated_at,
});

export async function ownConversation(db, actor, id, lock = false) {
  requireStaff(actor);
  const { rows: [conversation] } = await db.query(
    `SELECT * FROM academy.ai_conversations WHERE id=$1 AND actor_id=$2 AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`,
    [studioUuid(id), actor.id]);
  if (!conversation) throw new AcademyError(404, 'Conversation not found.');
  return conversation;
}

// A compact outline for the planner, with short references in place of database identifiers.
async function courseOutline(db, courseId) {
  const { rows } = await db.query(
    `SELECT m.id AS module_id, m.title AS module_title, l.id, l.title,
       EXISTS (SELECT 1 FROM academy.assignments a JOIN academy.assignment_quiz_versions q ON q.assignment_id=a.id
         WHERE a.lesson_id=l.id) AS quiz,
       EXISTS (SELECT 1 FROM academy.materials f WHERE f.lesson_id=l.id AND f.archived_at IS NULL AND f.mime_type=$2) AS slides
     FROM academy.modules m LEFT JOIN academy.lessons l ON l.module_id=m.id
     WHERE m.course_id=$1 ORDER BY m.position,l.position`, [courseId, pptxType]);
  const refs = new Map();
  const outline = [];
  for (const row of rows) {
    let module = outline.at(-1);
    if (!module || module.id !== row.module_id) {
      if (outline.length >= 40) break;
      module = { id: row.module_id, ref: 'M' + (outline.length + 1), title: studioContextText(row.module_title, 80), lessons: [] };
      outline.push(module);
      refs.set(module.ref, { kind: 'module', id: module.id, title: row.module_title });
    }
    if (row.id && module.lessons.length < 30) {
      const ref = 'L' + module.ref.slice(1) + '.' + (module.lessons.length + 1);
      module.lessons.push({ ref, title: studioContextText(row.title, 80), quiz: row.quiz, slides: row.slides, id: row.id });
      refs.set(ref, { kind: 'lesson', id: row.id, title: row.title, moduleId: module.id });
    }
  }
  return { refs, outline };
}

function requestText(value) {
  if (typeof value !== 'string' || !value.trim()) throw new AcademyError(400, 'Type what you would like Studio to do.');
  if (value.length > 2400) throw new AcademyError(400, 'Shorten the request to 2,400 characters.');
  return studioContextText(value, 2400);
}

async function threadView(db, conversation) {
  const { rows: messages } = await db.query(
    `SELECT id, role, content, question, mode, created_at AS "createdAt" FROM academy.ai_messages
     WHERE conversation_id=$1 AND superseded_at IS NULL ORDER BY created_at,(role='assistant'),id`, [conversation.id]);
  const { rows: actions } = await db.query(
    `SELECT a.* FROM academy.ai_actions a JOIN academy.ai_messages m ON m.id=a.message_id
     WHERE a.conversation_id=$1 AND (m.superseded_at IS NULL OR a.state IN ('applied','restored'))
     ORDER BY a.created_at,a.position`, [conversation.id]);
  return { conversation: conversationView(conversation), messages, actions: actions.map(actionView) };
}

async function postMessage(db, actor, id, body, provider, signal) {
  const conversation = await ownConversation(db, actor, id);
  const prompt = requestText(body?.prompt);
  if (body?.requestKey) {
    // A retried send (double click, flaky connection) returns the turn that already exists.
    const { rows: [sent] } = await db.query(
      `SELECT 1 FROM academy.ai_messages m JOIN academy.ai_generations g ON g.id=m.generation_id
       WHERE m.conversation_id=$1 AND g.actor_id=$2 AND g.request_key=$3`, [conversation.id, actor.id, studioUuid(body.requestKey)]);
    if (sent) return threadView(db, conversation);
  }
  const mode = body?.mode ?? 'auto';
  if (!studioModes.includes(mode)) throw new AcademyError(400, 'Choose a Studio mode.');
  const courseId = body?.courseId === undefined ? conversation.course_id : body.courseId || null;
  if (courseId) studioUuid(courseId);
  const suppliedContext = body?.context ?? (courseId === conversation.course_id && conversation.context?.kind ? conversation.context : null);
  const focus = await resolveStudioContext(db, actor, courseId, courseId ? suppliedContext : null);
  const course = courseId ? await requireCourse(db, actor, courseId, { edit: true }) : null;
  const { refs, outline } = courseId ? await courseOutline(db, courseId) : { refs: new Map(), outline: [] };
  if (course) refs.set('C', { kind: 'course', id: course.id, title: course.title });
  const focusRef = suppliedContext?.id ? [...refs].find(([, item]) => item.id === suppliedContext.id)?.[0] : course ? 'C' : null;

  const editing = body?.editMessageId ? studioUuid(body.editMessageId) : null;
  const { rows: history } = await db.query(
    `SELECT id, role, content, created_at FROM academy.ai_messages
     WHERE conversation_id=$1 AND superseded_at IS NULL ORDER BY created_at,(role='assistant'),id`, [conversation.id]);
  const cut = editing ? history.findIndex((item) => item.id === editing && item.role === 'user') : history.length;
  if (cut < 0) throw new AcademyError(404, 'That message is no longer part of this conversation.');
  const kept = history.slice(0, cut);
  const recent = kept.slice(-6).map(({ role, content }) => ({ role, text: content.slice(0, 500) }));
  const summary = kept.slice(0, -6).filter(({ role }) => role === 'user').slice(-10)
    .map(({ content }) => content.slice(0, 110)).join(' · ').slice(0, 700);

  const input = {
    mode, request: prompt,
    course: course ? { title: studioContextText(course.title, 160), status: course.status } : null,
    outline: outline.map(({ ref, title, lessons }) => ({ ref, title,
      lessons: lessons.map((lesson) => ({ ref: lesson.ref, title: lesson.title, hasQuiz: lesson.quiz, hasSlides: lesson.slides })) })),
    focus: focus ? { ref: focusRef, kind: focus.kind, title: focus.title, excerpt: (focus.source || '').slice(0, 1200) } : null,
    earlier: summary, recent,
  };
  const draft = await generateStudioDraft(db, actor, input, {
    courseId, kind: 'chat', requestKey: body?.requestKey, reuse: false, signal,
    custom: {
      message: planMessage, parse: (value) => validatedPlan(value, refs, mode),
      problem: 'Studio could not read that request. Try saying it another way.',
    },
  }, provider);
  const plan = draft.result;

  return transaction(db, async (client) => {
    const current = await ownConversation(client, actor, conversation.id, true);
    const { rows: [seen] } = await client.query('SELECT id FROM academy.ai_messages WHERE generation_id=$1', [draft.id]);
    if (!seen) {
      if (editing) {
        const { rows: [from] } = await client.query(
          'SELECT created_at FROM academy.ai_messages WHERE id=$1 AND conversation_id=$2 AND superseded_at IS NULL', [editing, current.id]);
        if (!from) throw new AcademyError(409, 'This conversation changed. Reload it and try again.');
        await client.query(`UPDATE academy.ai_actions SET state='discarded' WHERE conversation_id=$1
          AND state IN ('planned','ready','failed') AND message_id IN (
            SELECT id FROM academy.ai_messages WHERE conversation_id=$1 AND superseded_at IS NULL AND created_at >= $2)`,
        [current.id, from.created_at]);
        await client.query(`UPDATE academy.ai_messages SET superseded_at=now()
          WHERE conversation_id=$1 AND superseded_at IS NULL AND created_at >= $2`, [current.id, from.created_at]);
      }
      await client.query(`INSERT INTO academy.ai_messages(conversation_id,role,content,mode) VALUES($1,'user',$2,$3)`,
        [current.id, prompt, mode]);
      const { rows: [reply] } = await client.query(
        `INSERT INTO academy.ai_messages(conversation_id,role,content,question,mode,generation_id)
         VALUES($1,'assistant',$2,$3,$4,$5) RETURNING id`, [current.id, plan.reply, plan.question, mode, draft.id]);
      for (const [index, action] of plan.actions.entries()) {
        await client.query(
          `INSERT INTO academy.ai_actions(conversation_id,message_id,actor_id,course_id,position,kind,target,title,instruction)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [current.id, reply.id, actor.id, courseId, index + 1, action.kind, JSON.stringify(action.target), action.title, action.instruction]);
      }
      const untitled = current.title === 'New conversation';
      await client.query(`UPDATE academy.ai_conversations SET updated_at=now(), course_id=$2, context=$3, summary=$4, title=$5 WHERE id=$1`,
        [current.id, courseId, JSON.stringify(courseId && suppliedContext?.kind ? { kind: suppliedContext.kind, id: suppliedContext.id } : {}),
          summary, untitled ? (plan.title || prompt).slice(0, 80) : current.title]);
    }
    const { rows: [fresh] } = await client.query('SELECT * FROM academy.ai_conversations WHERE id=$1', [current.id]);
    return threadView(client, fresh);
  });
}

export function registerStudioChat(router, database, handle, generator, drive) {
  const fixture = (method) => generator?.[method] && {
    ready: () => generator.ready(), generate: (message, signal) => generator[method](message, signal),
  };
  // Without a fixture generator the shared live provider and its budget rules apply.
  const provider = (method) => generator ? fixture(method) ?? { ready: () => false, generate: async () => {
    throw new AcademyError(503, 'Claude drafting is unavailable.');
  } } : undefined;
  const stopSignal = (req, res) => {
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    void req;
    return controller.signal;
  };

  router.get('/studio/assets', handle(async (req, res) => {
    requireStaff(req.academyActor);
    res.json({ assets: visualAssets, images: imageGenerationStatus() });
  }));
  router.get('/studio/conversations', handle(async (req, res) => {
    const actor = req.academyActor;
    requireStaff(actor);
    const { rows } = await database().query(
      `SELECT * FROM academy.ai_conversations WHERE actor_id=$1 AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 60`, [actor.id]);
    res.json({ conversations: rows.map(conversationView) });
  }));
  router.post('/studio/conversations', handle(async (req, res) => {
    const actor = req.academyActor;
    requireStaff(actor);
    const db = database();
    const courseId = req.body?.courseId || null;
    if (courseId) await requireCourse(db, actor, studioUuid(courseId), { edit: true });
    const context = courseId && req.body?.context?.kind && req.body.context.kind !== 'course'
      ? { kind: String(req.body.context.kind).slice(0, 20), id: studioUuid(req.body.context.id) } : {};
    if (context.kind) await resolveStudioContext(db, actor, courseId, context);
    const { rows: [row] } = await db.query(
      `INSERT INTO academy.ai_conversations(id,actor_id,course_id,context,title) VALUES($1,$2,$3,$4,'New conversation') RETURNING *`,
      [randomUUID(), actor.id, courseId, JSON.stringify(context)]);
    res.status(201).json({ conversation: conversationView(row), messages: [], actions: [] });
  }));
  router.get('/studio/conversations/:id', handle(async (req, res) => {
    const db = database();
    res.json(await threadView(db, await ownConversation(db, req.academyActor, req.params.id)));
  }));
  router.patch('/studio/conversations/:id', handle(async (req, res) => {
    const db = database();
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title || title.length > 80) throw new AcademyError(400, 'Enter a name of up to 80 characters.');
    const conversation = await ownConversation(db, req.academyActor, req.params.id);
    const { rows: [row] } = await db.query('UPDATE academy.ai_conversations SET title=$2 WHERE id=$1 RETURNING *', [conversation.id, title]);
    res.json({ conversation: conversationView(row) });
  }));
  router.delete('/studio/conversations/:id', handle(async (req, res) => {
    const db = database();
    const conversation = await ownConversation(db, req.academyActor, req.params.id);
    await db.query(`UPDATE academy.ai_actions SET state='discarded' WHERE conversation_id=$1 AND state IN ('planned','ready','failed')`, [conversation.id]);
    await db.query('UPDATE academy.ai_conversations SET deleted_at=now() WHERE id=$1', [conversation.id]);
    res.status(204).end();
  }));
  router.post('/studio/conversations/:id/messages', handle(async (req, res) => {
    res.status(201).json(await postMessage(database(), req.academyActor, req.params.id, req.body, provider('studioPlan'), stopSignal(req, res)));
  }));
  registerStudioActions(router, database, handle, provider, stopSignal, drive);
}
