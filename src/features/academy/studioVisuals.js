import { AcademyError, transaction } from './database.js';
import { audit, requireLesson } from './content.js';
import { requireCourse } from './courses.js';
import { validateLessonBlocks } from './lessonBlocks.js';
import { validatedStudioVisualBlocks } from './studioContent.js';
import { requireStaff, studioUuid } from './studioUsage.js';

export async function savedSpecialDraft(db, actor, id, kind, lock = false) {
  requireStaff(actor);
  const { rows: [job] } = await db.query(`SELECT id,course_id,result FROM academy.ai_generations
    WHERE id=$1 AND actor_id=$2 AND kind=$3 AND status='succeeded'${lock ? ' FOR UPDATE' : ''}`,
  [studioUuid(id), actor.id, kind]);
  if (!job || job.result?.discardedAt) throw new AcademyError(404, 'Draft not found.');
  if (job.course_id) await requireCourse(db, actor, job.course_id, { edit: true });
  return job;
}

async function changeVisual(db, actor, id, body, restore) {
  requireStaff(actor);
  if (body?.confirm !== true) throw new AcademyError(400, 'Review the visual and confirm before continuing.');
  const { courseId, lessonId } = body;
  return transaction(db, async (client) => {
    const course = await requireCourse(client, actor, courseId, { edit: true, lock: true });
    if (course.status === 'archived') throw new AcademyError(409, 'Reopen the course before changing a visual.');
    await requireLesson(client, courseId, lessonId);
    const { id: draftId, result, course_id: draftCourse } = await savedSpecialDraft(client, actor, id, 'visual', true);
    if (draftCourse && draftCourse !== course.id) throw new AcademyError(404, 'Draft not found for this course.');
    const { rows: [lesson] } = await client.query(`SELECT learning_blocks AS blocks,learning_blocks_version AS version
      FROM academy.lessons WHERE id=$1 FOR UPDATE`, [lessonId]);
    const change = restore ? restoreAttachment(result.attachment, lessonId, lesson)
      : prepareAttachment(result, draftId, course.id, lessonId, lesson, body);
    if (!change) return lesson;
    const { rows: [saved] } = await client.query(`UPDATE academy.lessons SET learning_blocks=$2,
      learning_blocks_version=learning_blocks_version+1 WHERE id=$1
      RETURNING learning_blocks AS blocks,learning_blocks_version AS version`, [lessonId, JSON.stringify(change.blocks)]);
    const attachment = { ...change.attachment, version: saved.version };
    await client.query('UPDATE academy.ai_generations SET result=$2, course_id=$3 WHERE id=$1',
      [id, JSON.stringify({ ...result, attachment }), course.id]);
    await audit(client, actor, course.id, restore ? 'ai.visual.restored' : 'ai.visual.attached');
    return saved;
  });
}

function prepareAttachment(result, draftId, courseId, lessonId, lesson, body) {
  if (result.attachment) {
    if (result.attachment.lessonId === lessonId && !result.attachment.restoredAt) return null;
    throw new AcademyError(409, 'This visual has already been attached. Generate a new draft to attach again.');
  }
  const approved = validatedStudioVisualBlocks(body.blocks ?? result.blocks, `visual-${draftId}`);
  const blocks = [...lesson.blocks];
  let position = blocks.length;
  let remove = 0;
  if (body.replaceBlockId) {
    if (body.version !== lesson.version) throw new AcademyError(409, 'The lesson changed. Review the current blocks before replacing one.');
    position = blocks.findIndex(({ id }) => id === body.replaceBlockId);
    if (position < 0) throw new AcademyError(404, 'Choose a block in this lesson.');
    remove = 1;
  }
  if (blocks.length + approved.length - remove > 20) {
    throw new AcademyError(409, 'This lesson is nearly full. Remove unused blocks or choose another lesson.');
  }
  const [previous] = blocks.splice(position, remove, ...approved);
  return { blocks: validateLessonBlocks(blocks), attachment: { courseId, lessonId, position,
    previous, blockIds: approved.map(({ id }) => id) } };
}

function restoreAttachment(attachment, lessonId, lesson) {
  if (!attachment || attachment.lessonId !== lessonId) {
    throw new AcademyError(404, 'This visual is not attached to that lesson.');
  }
  if (attachment.restoredAt) return null;
  if (attachment.version !== lesson.version) {
    throw new AcademyError(409, 'The lesson changed after approval. Review its current blocks before making another change.');
  }
  const blocks = lesson.blocks.filter(({ id }) => !attachment.blockIds.includes(id));
  if (attachment.previous) blocks.splice(attachment.position, 0, attachment.previous);
  return { blocks, attachment: { ...attachment, restoredAt: new Date().toISOString() } };
}

async function discardVisual(db, actor, id, body) {
  if (body?.confirm !== true) throw new AcademyError(400, 'Confirm that you want to discard this visual draft.');
  await transaction(db, async (client) => {
    const job = await savedSpecialDraft(client, actor, id, 'visual', true);
    if (job.result.attachment) throw new AcademyError(409, 'This visual is attached. Manage its blocks from the lesson.');
    await client.query('UPDATE academy.ai_generations SET result=$2 WHERE id=$1',
      [id, JSON.stringify({ ...job.result, discardedAt: new Date().toISOString() })]);
    await audit(client, actor, job.course_id, 'ai.visual.discarded');
  });
}

export function registerStudioVisuals(router, database, handle) {
  for (const [path, kind] of [['visuals', 'visual'], ['quizzes', 'quiz']]) {
    router.get(`/studio/${path}/:id`, handle(async (req, res) => {
      const { id, course_id: courseId, result } = await savedSpecialDraft(database(), req.academyActor, req.params.id, kind);
      res.json({ id, courseId, result });
    }));
  }
  for (const action of ['attach', 'restore']) {
    router.post(`/studio/visuals/:id/${action}`, handle(async (req, res) => {
      res.json(await changeVisual(database(), req.academyActor, req.params.id, req.body, action === 'restore'));
    }));
  }
  router.post('/studio/visuals/:id/discard', handle(async (req, res) => {
    await discardVisual(database(), req.academyActor, req.params.id, req.body);
    res.status(204).end();
  }));
}
