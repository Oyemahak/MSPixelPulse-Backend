import { pipeline } from 'node:stream/promises';
import { academyRichField } from './richText.js';
import { academyDriveStorage, initiateAcademyUpload, confirmAcademyUpload } from './materials.js';
import { requireLesson } from './content.js';
import { AcademyError, transaction } from './database.js';
import { requireCourse } from './courses.js';
import { completeSubmittedLesson, requireLessonProgression, studentProgression } from './progression.js';
import { checkQuizAnswer, friendlyAttempt, friendlyFeedback, friendlyQuiz, publishQuiz, submitQuiz, viewQuiz } from './quizzes.js';
import { queueEarnedCertificate } from './certificateDelivery.js';

const hasQuiz = 'EXISTS (SELECT 1 FROM academy.assignment_quiz_versions q WHERE q.assignment_id=a.id) AS "hasQuiz"';

const completionOnly = (actor, course) => actor.role === 'student' && course.quizFeedback === 'completion';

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

async function assignment(client, courseId, assignmentId, actor) {
  const { rows } = await client.query(`SELECT id,title,instructions,instructions_html AS "instructionsHtml",lesson_id,max_marks,
    optional,archived_at AS "archivedAt",${hasQuiz}
    FROM academy.assignments a WHERE course_id=$1 AND id=$2`, [courseId, uuid(assignmentId)]);
  // Archived homework stays on record for staff. Students no longer see or submit it.
  if (!rows.length || (rows[0].archivedAt && actor?.role === 'student')) throw new AcademyError(404, 'Assignment not found.');
  return rows[0];
}

export function listAssignments(db, actor, courseId) {
  return transaction(db, async client => {
    const course = await requireCourse(client, actor, courseId);
    const { rows } = await client.query(`SELECT id,title,lesson_id,optional,archived_at AS "archivedAt",${hasQuiz}
      FROM academy.assignments a WHERE course_id=$1 AND ($2 OR archived_at IS NULL) ORDER BY created_at,id`,
      [courseId, actor.role !== 'student']);
    if (actor.role !== 'student') return rows;
    const states = await studentProgression(client, course, actor.id);
    const { rows: attempts } = await client.query(
      'SELECT DISTINCT ON(assignment_id) assignment_id,status FROM academy.assignment_attempts WHERE course_id=$1 AND student_id=$2 ORDER BY assignment_id,attempt DESC',
      [courseId,actor.id]);
    const status = new Map(attempts.map((item) => [item.assignment_id,item.status]));
    // Homework for draft lessons stays hidden, and guided courses show students quizzes only.
    return rows.filter((item) => (!item.lesson_id || states.has(item.lesson_id)) && (course.learningMode !== 'guided' || item.hasQuiz)).map((item) => ({
      ...item, locked: Boolean(states.get(item.lesson_id)?.locked), status: status.get(item.id) || null,
    }));
  });
}

async function editAssignment(db, actor, courseId, assignmentId, input) {
  const title = field(input,'title',160);
  const instructions = academyRichField(input,'instructions',12000);
  return transaction(db, async (client) => {
    const course = await requireCourse(client,actor,courseId,{edit:true,lock:true});
    if (course.status === 'archived') throw new AcademyError(409,'Reopen the course before editing homework.');
    await assignment(client, courseId, assignmentId, actor);
    const { rows: [saved] } = await client.query(`UPDATE academy.assignments a
      SET title=$3,instructions=$4,instructions_html=$5 WHERE course_id=$1 AND id=$2
      RETURNING id,title,lesson_id,${hasQuiz}`,[courseId,assignmentId,title,instructions.text,instructions.html]);
    await audit(client,actor,courseId,'assignment.updated');
    return saved;
  });
}

export function createAssignment(db, actor, courseId, input) {
  return transaction(db, async client => {
    const course = await requireCourse(client, actor, courseId, { edit: true, lock: true });
    if (course.status === 'archived') throw new AcademyError(409,'Reopen the course before adding homework.');
    const title = field(input, 'title', 160);
    const instructions = academyRichField(input, 'instructions', 12000);
    const lessonId = input?.lessonId ?? null;
    if (lessonId) await requireLesson(client, courseId, lessonId);
    const maxMarks = input.quiz ? 100 : input.maxMarks;
    if (!Number.isInteger(maxMarks) || maxMarks < 1 || maxMarks > 10000) {
      throw new AcademyError(400, 'Enter the maximum marks for this practice assignment.');
    }
    const { rows: [saved] } = await client.query(`INSERT INTO academy.assignments
      (course_id,title,instructions,instructions_html,max_marks,lesson_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,title,lesson_id,max_marks`,
      [courseId, title, instructions.text, instructions.html, maxMarks, lessonId]);
    if (input.quiz) await publishQuiz(client, actor, courseId, saved.id, input.quiz);
    await audit(client, actor, courseId, 'assignment.created');
    return { ...saved, hasQuiz: Boolean(input.quiz) };
  });
}

// Marks homework as optional practice, or archives and restores it. Attempts and grades are never removed.
async function setRequirement(db, actor, courseId, assignmentId, input) {
  const { optional, archived } = input ?? {};
  if (![optional, archived].some((value) => typeof value === 'boolean') ||
      [optional, archived].some((value) => value !== undefined && typeof value !== 'boolean')) {
    throw new AcademyError(400, 'Choose whether this homework is optional or archived.');
  }
  return transaction(db, async (client) => {
    const course = await requireCourse(client, actor, courseId, { edit: true, lock: true });
    if (course.status === 'archived') throw new AcademyError(409, 'Reopen the course before editing homework.');
    await assignment(client, courseId, assignmentId, actor);
    const { rows: [saved] } = await client.query(`UPDATE academy.assignments a SET optional=coalesce($3,optional),
      archived_at=CASE WHEN $4::boolean IS NULL THEN archived_at WHEN $4 THEN coalesce(archived_at,now()) ELSE NULL END
      WHERE course_id=$1 AND id=$2 RETURNING id,title,lesson_id,optional,archived_at AS "archivedAt",${hasQuiz}`,
      [courseId, assignmentId, optional ?? null, archived ?? null]);
    await audit(client, actor, courseId, archived === true ? 'assignment.archived' : archived === false ? 'assignment.restored' : 'assignment.requirement_updated');
    return saved;
  });
}

function audit(client, actor, courseId, action) {
  return client.query('INSERT INTO academy.audit_events(actor_id,course_id,action) VALUES($1,$2,$3)', [actor.id, courseId, action]);
}

export function viewAssignment(db, actor, courseId, assignmentId, filterStudent) {
  return transaction(db, async client => {
    const course = await requireCourse(client, actor, courseId);
    const item = await assignment(client, courseId, assignmentId, actor);
    await requireLessonProgression(client,actor,course,item.lesson_id);
    const student = actor.role === 'student';
    const attemptsScope = [assignmentId, student ? actor.id : filterStudent || null, actor.role === 'tutor' ? actor.id : null];
    const restriction = ` AND ($2::text IS NULL OR item.student_id=$2) AND ($3::text IS NULL OR EXISTS (
      SELECT 1 FROM academy.enrollments e WHERE e.course_id=item.course_id AND e.user_id=item.student_id
      AND (e.assigned_tutor_id IS NULL OR e.assigned_tutor_id=$3)))`;
    const { rows: attempts } = await client.query(
      'SELECT id,student_id,attempt,answer,answer_html,status,score,feedback,feedback_html,submitted_at,reviewed_at FROM academy.assignment_attempts item WHERE assignment_id=$1' +
      ' AND NOT EXISTS (SELECT 1 FROM academy.assignment_quiz_attempts q WHERE q.attempt_id=item.id)' +
      restriction + ' ORDER BY submitted_at DESC,id', attemptsScope);

    let draft = null;
    if (student) {
      const result = await client.query('SELECT draft_text,draft_html,revision FROM academy.assignment_drafts WHERE assignment_id=$1 AND student_id=$2', [assignmentId, actor.id]);
      draft = result.rows[0] ?? null;
    }
    const { rows: files } = await client.query(
      'SELECT id,name,mime_type,attempt_id FROM academy.assignment_files item WHERE assignment_id=$1' +
      restriction + (student ? '' : ' AND attempt_id IS NOT NULL') + ' ORDER BY created_at,id',
      attemptsScope);
    return { assignment: item, attempts, draft, files };
  });
}

export function writeAnswer(db, actor, courseId, assignmentId, input, submit) {
  if (actor.role !== 'student') throw new AcademyError(403, 'Student access required.');
  return transaction(db, async client => {
    const course = await requireCourse(client, actor, courseId, { lock: true });
    const item = await assignment(client, courseId, assignmentId, actor);
    await requireLessonProgression(client,actor,course,item.lesson_id);
    if (item.hasQuiz) throw new AcademyError(409, 'Open the quiz to complete this homework.');
    const answer = academyRichField(input, 'answer', 30000, { required: false, images: false });
    const { rows: uploaded } = await client.query(
      'SELECT id FROM academy.assignment_files WHERE assignment_id=$1 AND student_id=$2 AND attempt_id IS NULL', [assignmentId,actor.id]);
    if (submit && !answer.text.trim() && !uploaded.length) throw new AcademyError(400, 'Write an answer or attach a file.');
    const key = [assignmentId, actor.id];
    const { rows: [last] } = await client.query('SELECT id,attempt,status FROM academy.assignment_attempts WHERE assignment_id=$1 AND student_id=$2 ORDER BY attempt DESC LIMIT 1', key);
    const { rows: [draft] } = await client.query('SELECT revision FROM academy.assignment_drafts WHERE assignment_id=$1 AND student_id=$2', key);
    if ((last && last.status !== 'needs_revision') || input?.previousAttempt !== (last?.id ?? null) || input?.revision !== (draft?.revision ?? null)) {
      throw new AcademyError(409, 'Your assignment changed. Reopen it to see the latest version.');
    }
    if (!submit) {
      const { rows } = await client.query(
        'INSERT INTO academy.assignment_drafts(course_id,assignment_id,student_id,draft_text,draft_html) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (assignment_id,student_id) DO UPDATE SET draft_text=excluded.draft_text,draft_html=excluded.draft_html,revision=gen_random_uuid(),updated_at=now() RETURNING revision',
        [courseId, assignmentId, actor.id, answer.text, answer.html],
      );
      return rows[0];
    }
    const { rows } = await client.query(
      'INSERT INTO academy.assignment_attempts(course_id,assignment_id,student_id,answer,answer_html,attempt) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,status,submitted_at',
      [courseId, assignmentId, actor.id, answer.text || 'Work attached.', answer.html, (last?.attempt ?? 0) + 1],
    );
    await client.query('UPDATE academy.assignment_files SET attempt_id=$3 WHERE assignment_id=$1 AND student_id=$2 AND attempt_id IS NULL', [...key,rows[0].id]);
    await client.query('DELETE FROM academy.assignment_drafts WHERE assignment_id=$1 AND student_id=$2', key);
    await completeSubmittedLesson(client, course, item.lesson_id, actor.id);
    await audit(client, actor, courseId, 'assignment.submitted');
    return rows[0];
  });
}

export function reviewAnswer(db, actor, courseId, assignmentId, attemptId, input) {
  return transaction(db, async client => {
    const course = await requireCourse(client, actor, courseId, { edit: true, lock: true });
    const item = await assignment(client, courseId, assignmentId, actor);
    if (actor.role === 'tutor') {
      const { rows: [authorized] } = await client.query(`SELECT a.id FROM academy.assignment_attempts a JOIN academy.enrollments e
        ON e.course_id=a.course_id AND e.user_id=a.student_id WHERE a.id=$1 AND a.assignment_id=$2
        AND (e.assigned_tutor_id IS NULL OR e.assigned_tutor_id=$3)`, [uuid(attemptId),assignmentId,actor.id]);
      if (!authorized) throw new AcademyError(404, 'Submission not found.');
    }
    const { status, score } = input ?? {};
    if (!['graded', 'needs_revision', 'completed'].includes(status)) throw new AcademyError(400, 'Choose a review outcome.');
    const feedback = academyRichField(input, 'feedback', 12000, { required: status === 'needs_revision', images: false });
    if (status === 'graded' && (!item.max_marks || !Number.isInteger(score) || score < 0 || score > item.max_marks)) throw new AcademyError(400, 'Enter a score within the assignment marks.');
    const { rows } = await client.query(
      "UPDATE academy.assignment_attempts SET status=$1,score=$2,feedback=$3,feedback_html=$4,reviewer_id=$5,reviewed_at=now() WHERE id=$6 AND assignment_id=$7 AND status='submitted' RETURNING id,status,student_id",
      [status, status === 'graded' ? score : null, feedback.text, feedback.html, actor.id, uuid(attemptId), assignmentId],
    );
    if (!rows.length) throw new AcademyError(409, 'This submission is unavailable for review.');
    await audit(client, actor, courseId, 'assignment.' + status);
    if (status === 'graded' || status === 'completed') await queueEarnedCertificate(client, course, rows[0].student_id);
    return rows[0];
  });
}

async function allowStudentUpload(db, actor, courseId, assignmentId, lock = false) {
  if (actor.role !== 'student') throw new AcademyError(403, 'Student access required.');
  const course = await requireCourse(db, actor, courseId, { lock });
  const item = await assignment(db, courseId, assignmentId, actor);
  await requireLessonProgression(db,actor,course,item.lesson_id);
  if (item.hasQuiz) throw new AcademyError(409, 'Open the quiz to complete this homework.');
  const { rows: [current] } = await db.query(
    'SELECT status FROM academy.assignment_attempts WHERE assignment_id=$1 AND student_id=$2 ORDER BY attempt DESC LIMIT 1',
    [assignmentId, actor.id]);
  if (current && current.status !== 'needs_revision') throw new AcademyError(409, 'This work has already been submitted.');
}

export function registerAssignments(router, database, handle, drive = academyDriveStorage, delivery) {
  const base = '/courses/:courseId/assignments';
  const args = req => [database(), req.academyActor, req.params.courseId];
  router.get(base, handle(async (req, res) => res.json({ assignments: await listAssignments(...args(req)) })));
  router.post(base, handle(async (req, res) => res.status(201).json(await createAssignment(...args(req), req.body))));
  const selectedStudent = (req) => typeof req.query.student === 'string' && req.query.student.length <= 128
    ? req.query.student : null;
  router.get(base + '/:assignmentId', handle(async (req, res) => res.json(await viewAssignment(...args(req), req.params.assignmentId, selectedStudent(req)))));
  router.patch(base + '/:assignmentId', handle(async (req, res) => res.json(await editAssignment(...args(req), req.params.assignmentId, req.body))));
  router.put(base + '/:assignmentId/requirement', handle(async (req, res) => res.json(await setRequirement(...args(req), req.params.assignmentId, req.body))));
  for (const [path, submit] of [['draft', false], ['submit', true]]) {
    router.put(base + '/:assignmentId/' + path, handle(async (req, res) => res.json(await writeAnswer(...args(req), req.params.assignmentId, req.body, submit))));
  }
  const itemPath = base + '/:assignmentId';
  const quizPath = itemPath + '/quiz';
  router.get(quizPath, handle(async (req, res) => {
    const [db, actor, courseId] = args(req);
    const { assignmentId } = req.params;
    const result = await transaction(db, async (client) => {
      const course = await requireCourse(client, actor, courseId);
      const item = await assignment(client, courseId, assignmentId, actor);
      await requireLessonProgression(client, actor, course, item.lesson_id);
      const view = await viewQuiz(client, actor, item.id, selectedStudent(req));
      return completionOnly(actor, course) ? friendlyQuiz(view) : view;
    });
    res.json(result);
  }));
  router.put(quizPath, handle(async (req, res) => {
    const [db, actor, courseId] = args(req);
    const { assignmentId } = req.params;
    const quiz = await transaction(db, async (client) => {
      const course = await requireCourse(client, actor, courseId, { edit: true, lock: true });
      if (course.status === 'archived') throw new AcademyError(409, 'Reopen the course before editing homework.');
      const item = await assignment(client, courseId, assignmentId, actor);
      return publishQuiz(client, actor, courseId, item.id, req.body);
    });
    res.json({ quiz });
  }));
  router.post(quizPath + '/check', handle(async (req, res) => {
    const [db, actor, courseId] = args(req);
    if (actor.role !== 'student') throw new AcademyError(403, 'Student access required.');
    const result = await transaction(db, async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const course = await requireCourse(client, actor, courseId);
      const item = await assignment(client, courseId, req.params.assignmentId, actor);
      await requireLessonProgression(client, actor, course, item.lesson_id);
      const checked = await checkQuizAnswer(client, item.id, req.body);
      return completionOnly(actor, course) ? { feedback: friendlyFeedback(checked.feedback) } : checked;
    });
    res.set('Cache-Control', 'no-store').json(result);
  }));
  router.post(quizPath + '/attempts', handle(async (req, res) => {
    const [db, actor, courseId] = args(req);
    if (actor.role !== 'student') throw new AcademyError(403, 'Student access required.');
    const { assignmentId } = req.params;
    const result = await transaction(db, async (client) => {
      const course = await requireCourse(client, actor, courseId, { lock: true });
      const item = await assignment(client, courseId, assignmentId, actor);
      await requireLessonProgression(client, actor, course, item.lesson_id);
      const attempt = await submitQuiz(client, actor, courseId, item.id, req.body);
      await completeSubmittedLesson(client, course, item.lesson_id, actor.id);
      await queueEarnedCertificate(client, course, actor.id);
      return completionOnly(actor, course) ? { attempt: friendlyAttempt(attempt.attempt) } : attempt;
    });
    await delivery.start(db, courseId, actor.id);
    res.status(201).json(result);
  }));
  router.post(itemPath + '/files/upload', handle(async (req,res) => {
    const [db, actor, courseId] = args(req);
    const { assignmentId } = req.params;
    await allowStudentUpload(db, actor, courseId, assignmentId);
    res.json(await initiateAcademyUpload(drive, req.body, req.get('origin'), 'academy-assignment',
      { actorId: actor.id, courseId, assignmentId }));
  }));
  router.post(itemPath + '/files/complete', handle(async (req,res) => {
    const [db, actor, courseId] = args(req);
    const { assignmentId } = req.params;
    await allowStudentUpload(db, actor, courseId, assignmentId);
    const { upload, driveId } = await confirmAcademyUpload(drive, req.body, 'academy-assignment',
      { actorId: actor.id, courseId, assignmentId });
    const file = await transaction(db, async (client) => {
      await allowStudentUpload(client, actor, courseId, assignmentId, true);
      const values = [upload.id, courseId, assignmentId, actor.id, driveId, upload.name, upload.mimeType, upload.size];
      const { rows: [existing] } = await client.query('SELECT id,name FROM academy.assignment_files WHERE id=$1 AND drive_file_id=$2',
        [upload.id, driveId]);
      if (existing) return existing;
      const limit = await client.query('SELECT count(*)::int AS count FROM academy.assignment_files WHERE assignment_id=$1 AND student_id=$2 AND attempt_id IS NULL',
        [assignmentId, actor.id]);
      if (limit.rows[0].count >= 6) throw new AcademyError(409, 'A submission can contain up to six files.');
      const { rows: [saved] } = await client.query(
        'INSERT INTO academy.assignment_files(id,course_id,assignment_id,student_id,drive_file_id,name,mime_type,size_bytes) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,name', values);
      return saved;
    });
    res.status(201).json(file);
  }));
  router.get(itemPath + '/files/:id/download', handle(async (req,res) => {
    const [db, actor, courseId] = args(req);
    const { assignmentId, id } = req.params;
    const course = await requireCourse(db, actor, courseId);
    const item = await assignment(db, courseId, assignmentId, actor);
    await requireLessonProgression(db,actor,course,item.lesson_id);
    const student = actor.role === 'student';
    const tutor = actor.role === 'tutor';
    const restriction = student ? ' AND student_id=$4' : tutor ? ` AND EXISTS (
      SELECT 1 FROM academy.enrollments e WHERE e.course_id=item.course_id AND e.user_id=item.student_id
      AND (e.assigned_tutor_id IS NULL OR e.assigned_tutor_id=$4))` : '';
    const { rows: [file] } = await db.query(
      'SELECT drive_file_id,name FROM academy.assignment_files item WHERE course_id=$1 AND assignment_id=$2 AND id=$3' +
      restriction + (student ? '' : ' AND attempt_id IS NOT NULL'),
      student || tutor ? [courseId,assignmentId,uuid(id),actor.id] : [courseId,assignmentId,uuid(id)]);
    if (!file) throw new AcademyError(404, 'Attachment not found.');
    const stream = await drive.download(file.drive_file_id);
    res.attachment(file.name).type('application/octet-stream');
    await pipeline(stream, res);
  }));
  router.post(itemPath + '/confirm-practice', handle(async (req,res) => {
    const [db, actor, courseId] = args(req);
    const { assignmentId } = req.params;
    const studentId = typeof req.body?.studentId === 'string' ? req.body.studentId.trim() : '';
    if (!studentId || studentId.length > 128) throw new AcademyError(400, 'Select an enrolled student.');
    const feedback = academyRichField(req.body, 'feedback', 12000, { required: false, images: false });
    const result = await transaction(db, async (client) => {
      const course = await requireCourse(client, actor, courseId, { edit: true, lock: true });
      const item = await assignment(client, courseId, assignmentId, actor);
      if (item.hasQuiz) throw new AcademyError(409, 'The student can submit this homework in the quiz.');
      const { rows: [membership] } = await client.query(
        "SELECT assigned_tutor_id FROM academy.enrollments WHERE course_id=$1 AND user_id=$2 AND status='active'",
        [courseId, studentId]);
      if (!membership || (actor.role === 'tutor' && membership.assigned_tutor_id && membership.assigned_tutor_id !== actor.id)) {
        throw new AcademyError(404, 'Enrollment not found.');
      }
      const { rows: [last] } = await client.query(
        'SELECT attempt,status FROM academy.assignment_attempts WHERE assignment_id=$1 AND student_id=$2 ORDER BY attempt DESC LIMIT 1',
        [assignmentId, studentId]);
      if (last && !['needs_revision'].includes(last.status)) throw new AcademyError(409, 'Review the existing attempt instead.');
      const { rows: [saved] } = await client.query(
        `INSERT INTO academy.assignment_attempts(course_id,assignment_id,student_id,answer,attempt,status,reviewer_id,reviewed_at,feedback,feedback_html)
         VALUES($1,$2,$3,'Practical work observed by the tutor.',$4,'completed',$5,now(),$6,$7) RETURNING id`,
        [courseId, assignmentId, studentId, (last?.attempt ?? 0) + 1, actor.id, feedback.text, feedback.html]);
      await audit(client, actor, courseId, 'assignment.practice_confirmed');
      await completeSubmittedLesson(client, course, item.lesson_id, studentId);
      await queueEarnedCertificate(client, course, studentId);
      return saved;
    });
    await delivery.start(db, courseId, studentId);
    res.status(201).json(result);
  }));
  router.patch(base + '/:assignmentId/attempts/:attemptId', handle(async (req, res) => {
    const [db, actor, courseId] = args(req);
    const { student_id, ...result } = await reviewAnswer(db, actor, courseId, req.params.assignmentId, req.params.attemptId, req.body);
    if (result.status === 'graded' || result.status === 'completed') await delivery.start(db, courseId, student_id);
    res.json(result);
  }));
}
