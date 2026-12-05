import { AcademyError, transaction } from './database.js';
import { requireCourse } from './courses.js';

function field(input, key, limit, required = true) {
  const value = input?.[key];
  if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) {
    throw new AcademyError(400, 'Check the ' + key + ' field.');
  }
  return value.trim();
}

function uuid(value) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) throw new AcademyError(404, 'Assignment record not found.');
  return value;
}

async function assignment(client, courseId, assignmentId) {
  const { rows } = await client.query('SELECT id,title,instructions,max_marks FROM academy.assignments WHERE course_id=$1 AND id=$2', [courseId, uuid(assignmentId)]);
  if (!rows.length) throw new AcademyError(404, 'Assignment not found.');
  return rows[0];
}

export function listAssignments(db, actor, courseId) {
  return transaction(db, async client => {
    await requireCourse(client, actor, courseId);
    const { rows } = await client.query('SELECT id,title FROM academy.assignments WHERE course_id=$1 ORDER BY created_at,id', [courseId]);
    return rows;
  });
}

export function createAssignment(db, actor, courseId, input) {
  return transaction(db, async client => {
    await requireCourse(client, actor, courseId, { edit: true, lock: true });
    const title = field(input, 'title', 160);
    const instructions = field(input, 'instructions', 12000);
    const marks = input?.maxMarks;
    if (!Number.isInteger(marks) || marks < 1 || marks > 10000) throw new AcademyError(400, 'Maximum marks must be between 1 and 10000.');
    const { rows } = await client.query('INSERT INTO academy.assignments(course_id,title,instructions,max_marks) VALUES ($1,$2,$3,$4) RETURNING id,title', [courseId, title, instructions, marks]);
    await audit(client, actor, courseId, 'assignment.created');
    return rows[0];
  });
}

function audit(client, actor, courseId, action) {
  return client.query('INSERT INTO academy.audit_events(actor_id,course_id,action) VALUES($1,$2,$3)', [actor.id, courseId, action]);
}

export function viewAssignment(db, actor, courseId, assignmentId) {
  return transaction(db, async client => {
    await requireCourse(client, actor, courseId);
    const item = await assignment(client, courseId, assignmentId);
    const student = actor.role === 'student';
    const { rows: attempts } = await client.query(
      'SELECT id,student_id,attempt,answer,status,score,feedback,submitted_at,reviewed_at FROM academy.assignment_attempts WHERE assignment_id=$1' +
      (student ? ' AND student_id=$2' : '') + ' ORDER BY submitted_at DESC,id',
      student ? [assignmentId, actor.id] : [assignmentId],
    );
    let draft = null;
    if (student) {
      const result = await client.query('SELECT draft_text,revision FROM academy.assignment_drafts WHERE assignment_id=$1 AND student_id=$2', [assignmentId, actor.id]);
      draft = result.rows[0] ?? null;
    }
    return { assignment: item, attempts, draft };
  });
}

export function writeAnswer(db, actor, courseId, assignmentId, input, submit) {
  if (actor.role !== 'student') throw new AcademyError(403, 'Student access required.');
  return transaction(db, async client => {
    await requireCourse(client, actor, courseId, { lock: true });
    await assignment(client, courseId, assignmentId);
    const answer = field(input, 'answer', 30000, submit);
    const key = [assignmentId, actor.id];
    const { rows: [last] } = await client.query('SELECT id,attempt,status FROM academy.assignment_attempts WHERE assignment_id=$1 AND student_id=$2 ORDER BY attempt DESC LIMIT 1', key);
    const { rows: [draft] } = await client.query('SELECT revision FROM academy.assignment_drafts WHERE assignment_id=$1 AND student_id=$2', key);
    if ((last && last.status !== 'needs_revision') || input?.previousAttempt !== (last?.id ?? null) || input?.revision !== (draft?.revision ?? null)) {
      throw new AcademyError(409, 'Your assignment changed. Reopen it to see the latest version.');
    }
    if (!submit) {
      const { rows } = await client.query(
        'INSERT INTO academy.assignment_drafts(course_id,assignment_id,student_id,draft_text) VALUES ($1,$2,$3,$4) ON CONFLICT (assignment_id,student_id) DO UPDATE SET draft_text=excluded.draft_text,revision=gen_random_uuid(),updated_at=now() RETURNING revision',
        [courseId, assignmentId, actor.id, answer],
      );
      return rows[0];
    }
    const { rows } = await client.query(
      'INSERT INTO academy.assignment_attempts(course_id,assignment_id,student_id,answer,attempt) VALUES ($1,$2,$3,$4,$5) RETURNING id,status,submitted_at',
      [courseId, assignmentId, actor.id, answer, (last?.attempt ?? 0) + 1],
    );
    await client.query('DELETE FROM academy.assignment_drafts WHERE assignment_id=$1 AND student_id=$2', key);
    await audit(client, actor, courseId, 'assignment.submitted');
    return rows[0];
  });
}

export function reviewAnswer(db, actor, courseId, assignmentId, attemptId, input) {
  return transaction(db, async client => {
    await requireCourse(client, actor, courseId, { edit: true, lock: true });
    const item = await assignment(client, courseId, assignmentId);
    const { status, score } = input ?? {};
    if (!['graded', 'needs_revision'].includes(status)) throw new AcademyError(400, 'Choose a review outcome.');
    const feedback = field(input, 'feedback', 12000, status === 'needs_revision');
    if (status === 'graded' && (!Number.isInteger(score) || score < 0 || score > item.max_marks)) throw new AcademyError(400, 'Enter a score within the assignment marks.');
    const { rows } = await client.query(
      "UPDATE academy.assignment_attempts SET status=$1,score=$2,feedback=$3,reviewer_id=$4,reviewed_at=now() WHERE id=$5 AND assignment_id=$6 AND status='submitted' RETURNING id,status",
      [status, status === 'graded' ? score : null, feedback, actor.id, uuid(attemptId), assignmentId],
    );
    if (!rows.length) throw new AcademyError(409, 'This submission is unavailable for review.');
    await audit(client, actor, courseId, 'assignment.' + status);
    return rows[0];
  });
}

export function registerAssignments(router, database, handle) {
  const base = '/courses/:courseId/assignments';
  const args = req => [database(), req.academyActor, req.params.courseId];
  router.get(base, handle(async (req, res) => res.json({ assignments: await listAssignments(...args(req)) })));
  router.post(base, handle(async (req, res) => res.status(201).json(await createAssignment(...args(req), req.body))));
  router.get(base + '/:assignmentId', handle(async (req, res) => res.json(await viewAssignment(...args(req), req.params.assignmentId))));
  for (const [path, submit] of [['draft', false], ['submit', true]]) {
    router.put(base + '/:assignmentId/' + path, handle(async (req, res) => res.json(await writeAnswer(...args(req), req.params.assignmentId, req.body, submit))));
  }
  router.patch(base + '/:assignmentId/attempts/:attemptId', handle(async (req, res) => res.json(await reviewAnswer(...args(req), req.params.assignmentId, req.params.attemptId, req.body))));
}
