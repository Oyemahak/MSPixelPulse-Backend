import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { AcademyError, transaction } from './database.js';
import { requireCourse } from './courses.js';
import { requireStaff, studioUuid } from './studioUsage.js';
import { validateStudioResult, readableDraft } from './studioContent.js';

const operations = new Map([
  ['course-description', { table: 'courses', column: 'description', scope: 'id=$2', label: 'Course description' }],
  ['module-description', { table: 'modules', column: 'description', scope: 'course_id=$2', label: 'Module description' }],
  ['lesson', { table: 'lessons', column: 'instructions', scope: 'module_id IN (SELECT id FROM academy.modules WHERE course_id=$2)', label: 'Lesson' }],
  ['assignment', { table: 'assignments', column: 'instructions', scope: 'course_id=$2', label: 'Assignment' }],
  ['update-lessons', { bulk: true, label: 'Update several lessons' }],
  ['add-lessons', { table: 'modules', scope: 'course_id=$2', label: 'Add lessons' }],
  ['add-modules', { table: 'courses', scope: 'id=$2', label: 'Add modules' }],
]);

async function editCourse(db, actor, courseId, lock = false) {
  requireStaff(actor);
  const course = await requireCourse(db, actor, courseId, { edit: true, lock });
  if (course.status === 'archived') throw new AcademyError(409, 'Reopen the course before changing its content.');
  return course;
}

async function currentContent(client, spec, courseId, targetId, lessonIds) {
  if (spec.bulk) {
    const { rows: lessons } = await client.query(`SELECT l.id,l.title,l.instructions AS text,l.instructions_html AS html
      FROM academy.lessons l JOIN academy.modules m ON m.id=l.module_id
      WHERE m.course_id=$1 AND l.id=ANY($2::uuid[]) ORDER BY array_position($2::uuid[],l.id) FOR UPDATE OF l`,
    [courseId,lessonIds]);
    if (lessons.length !== lessonIds.length) throw new AcademyError(404, 'Choose lessons from this course.');
    const { rows: [course] } = await client.query('SELECT title FROM academy.courses WHERE id=$1',[courseId]);
    return { title:course.title,lessons };
  }
  const { table, column, scope } = spec;
  const { rows: [item] } = await client.query(
    `SELECT title${column ? `, ${column} AS text, ${column}_html AS html` : ''} FROM academy.${table}
     WHERE id=$1 AND ${scope} FOR UPDATE`,
    [targetId, courseId],
  );
  if (!item) throw new AcademyError(404, 'Choose an item in this course.');
  return item;
}

function moduleDescription(module) {
  return [...module.objectives, ...module.activities].map((point) => '• ' + point).join('\n');
}

function proposedContent(operation, draft, lessonIds) {
  const [first] = draft.modules;
  if (operation === 'add-modules') return draft.modules.map(({ title }) => ({ title }));
  if (operation === 'update-lessons') {
    if (!Array.isArray(lessonIds) || lessonIds.length < 2 || lessonIds.length !== draft.modules.length ||
        new Set(lessonIds).size !== lessonIds.length) {
      throw new AcademyError(400, 'Match each draft module to a different lesson in the course.');
    }
    const lessons = draft.modules.map((item,index) => ({
      id: studioUuid(lessonIds[index]), text: readableDraft(item).slice(0,20000).trim(), html: null,
    }));
    if (lessons.some(({ text }) => !text)) throw new AcademyError(400, 'Each selected lesson needs draft text.');
    return { lessons };
  }
  if (operation === 'add-lessons') {
    const lessons = draft.modules.map((item) => ({ title: item.title, text: readableDraft(item).slice(0, 20000) }));
    if (lessons.some(({ text }) => !text.trim())) throw new AcademyError(400, 'Generate lesson content before adding lessons.');
    return lessons;
  }
  const byOperation = {
    'course-description': () => draft.description,
    'module-description': () => moduleDescription(first),
    lesson: () => readableDraft(first),
    assignment: () => first.assignment,
  };
  const text = byOperation[operation]().slice(0, operation === 'lesson' ? 20000 : 12000).trim();
  if (!text) throw new AcademyError(400, 'Generate content for this change first.');
  return { text, html: null };
}

function proposalView(record) {
  return {
    id: record.id, courseId: record.course_id, operation: record.operation,
    label: operations.get(record.operation).label, previous: record.previous,
    proposed: record.proposed, state: record.state,
    canRestore: Boolean((operations.get(record.operation).column || operations.get(record.operation).bulk) && record.state === 'applied'),
  };
}

async function makeProposal(db, actor, job, body) {
  const operation = body?.operation;
  const spec = operations.get(operation);
  if (!spec || !job.course_id) throw new AcademyError(400, 'Select a course and an available change.');
  const target = spec.bulk ? job.course_id : studioUuid(body.targetId);
  const draft = validateStudioResult(body.draft ?? job.result);
  const proposed = proposedContent(operation, draft, body.lessonIds);
  const fingerprint = createHash('sha256').update(JSON.stringify({ operation, target, proposed })).digest('hex');
  return transaction(db, async (client) => {
    await editCourse(client, actor, job.course_id, true);
    const before = await currentContent(client, spec, job.course_id, target, proposed.lessons?.map(({ id }) => id));
    const { rows: [record] } = await client.query(
      `INSERT INTO academy.ai_proposals(generation_id,course_id,actor_id,operation,target_id,fingerprint,previous,proposed)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT(generation_id,fingerprint) DO UPDATE SET fingerprint=excluded.fingerprint RETURNING *`,
      [job.id, job.course_id, actor.id, operation, target, fingerprint, JSON.stringify(before), JSON.stringify(proposed)],
    );
    return proposalView(record);
  });
}

async function writeContent(client, record, spec, content) {
  if (spec.column) {
    const { table, column } = spec;
    await client.query(`UPDATE academy.${table} SET ${column}=$2,${column}_html=$3 WHERE id=$1`,
      [record.target_id, content.text, content.html]);
    return;
  }
  if (spec.bulk) {
    await client.query(`UPDATE academy.lessons lesson SET instructions=selection.text,instructions_html=selection.html
      FROM jsonb_to_recordset($1::jsonb) AS selection(id uuid,text text,html text)
      WHERE lesson.id=selection.id`,[JSON.stringify(content.lessons)]);
    return;
  }
  if (record.operation === 'add-modules') {
    await client.query(
      `INSERT INTO academy.modules(course_id,position,title)
       SELECT $1, base.position+draft.ordinality, draft.item->>'title'
       FROM (SELECT coalesce(max(position),0) AS position FROM academy.modules WHERE course_id=$1) base
       CROSS JOIN jsonb_array_elements($2::jsonb) WITH ORDINALITY AS draft(item,ordinality)`,
      [record.target_id, JSON.stringify(content)],
    );
    return;
  }
  await client.query(
    `INSERT INTO academy.lessons(module_id,position,title,instructions)
     SELECT $1, base.position+draft.ordinality, draft.item->>'title',draft.item->>'text'
     FROM (SELECT coalesce(max(position),0) AS position FROM academy.lessons WHERE module_id=$1) base
     CROSS JOIN jsonb_array_elements($2::jsonb) WITH ORDINALITY AS draft(item,ordinality)`,
    [record.target_id, JSON.stringify(content)],
  );
}

async function applyProposal(db, actor, id, restore) {
  requireStaff(actor);
  const proposalId = studioUuid(id);
  return transaction(db, async (client) => {
    const { rows: [owner] } = await client.query('SELECT course_id FROM academy.ai_proposals WHERE id=$1 AND actor_id=$2',
      [proposalId, actor.id]);
    if (!owner) throw new AcademyError(404, 'Change proposal not found.');
    await editCourse(client, actor, owner.course_id, true);
    const { rows: [record] } = await client.query('SELECT * FROM academy.ai_proposals WHERE id=$1 FOR UPDATE', [proposalId]);
    const nextState = restore ? 'restored' : 'applied';
    if (record.state === nextState) return proposalView(record);
    const spec = operations.get(record.operation);
    if (restore ? record.state !== 'applied' || !(spec.column || spec.bulk) : record.state !== 'review') {
      throw new AcademyError(409, 'This change cannot be applied in its current state.');
    }
    const current = await currentContent(client, spec, record.course_id, record.target_id, record.proposed.lessons?.map(({ id }) => id));
    let expected = record.previous;
    if (restore && spec.bulk) {
      expected = { ...record.previous,lessons:record.previous.lessons.map((lesson,index) => ({
        ...lesson,...record.proposed.lessons[index],
      })) };
    } else if (restore) {
      expected = { title:record.previous.title,...record.proposed };
    }
    if (!isDeepStrictEqual(current, expected)) throw new AcademyError(409, 'The content changed. Refresh before applying this change.');
    await writeContent(client, record, spec, restore ? record.previous : record.proposed);
    const { rows: [updated] } = await client.query(
      `UPDATE academy.ai_proposals SET state=$2,${restore ? 'restored_at' : 'applied_at'}=now() WHERE id=$1 RETURNING *`,
      [proposalId, nextState],
    );
    await client.query('INSERT INTO academy.audit_events(actor_id,course_id,action) VALUES($1,$2,$3)',
      [actor.id, record.course_id, restore ? 'ai.proposal.restored' : 'ai.proposal.applied']);
    return proposalView(updated);
  });
}

export function registerStudioProposals(router, database, handle, savedGeneration) {
  router.get('/studio/history', handle(async (req, res) => {
    const actor = req.academyActor;
    requireStaff(actor);
    const db = database();
    const { rows } = await db.query(
      `SELECT id, course_id AS "courseId", kind,
         coalesce(result->>'title', 'Quiz draft') AS title, created_at AS "createdAt"
       FROM academy.ai_generations WHERE actor_id=$1 AND kind IN ('studio','visual','quiz') AND status='succeeded'
       AND result->>'discardedAt' IS NULL
       AND (course_id IS NULL OR $2='admin' OR EXISTS (
         SELECT 1 FROM academy.courses c WHERE c.id=course_id AND (c.created_by=$1 OR EXISTS (
           SELECT 1 FROM academy.course_tutors t WHERE t.course_id=c.id AND t.user_id=$1))))
       ORDER BY created_at DESC LIMIT 20`, [actor.id, actor.role],
    );
    res.json({ drafts: rows });
  }));
  router.get('/studio/drafts/:id', handle(async (req, res) => {
    const job = await savedGeneration(database(), req.academyActor, req.params.id);
    res.json({ id: job.id, courseId: job.course_id, savedCourseId: job.saved_course_id, draft: job.result });
  }));
  router.post('/studio/drafts/:id/proposal', handle(async (req, res) => {
    const db = database();
    const job = await savedGeneration(db, req.academyActor, req.params.id);
    res.status(201).json(await makeProposal(db, req.academyActor, job, req.body));
  }));
  for (const verb of ['apply', 'restore']) {
    router.post('/studio/proposals/:id/' + verb, handle(async (req, res) => {
      if (req.body?.confirm !== true) throw new AcademyError(400, 'Review the change and confirm before continuing.');
      res.json(await applyProposal(database(), req.academyActor, req.params.id, verb === 'restore'));
    }));
  }
}
