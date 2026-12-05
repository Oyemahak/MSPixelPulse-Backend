import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
import { validateQuizQuestions } from '../../src/features/academy/quizQuestions.js';
import { publishQuiz } from '../../src/features/academy/quizzes.js';

const [sourcePath, mode = '--dry-run', databasePath, backupPath] = process.argv.slice(2);
if (!sourcePath || !['--dry-run', '--apply'].includes(mode) || (mode === '--apply' && (!databasePath || !backupPath))) {
  throw new Error('Pass the private quiz file and --dry-run, or --apply with connection and new backup paths.');
}

const { courseSlug, items } = JSON.parse(await readFile(sourcePath, 'utf8'));
if (typeof courseSlug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(courseSlug) ||
    !Array.isArray(items) || !items.length || new Set(items.map(({ key }) => key)).size !== items.length ||
    items.some(({ key }) => typeof key !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key))) {
  throw new Error('Use a course slug and one quiz with a unique curriculum key per assignment.');
}
const questionsByKey = new Map(items.map(({ key, questions }) => [key, validateQuizQuestions(questions)]));
if (mode === '--dry-run') {
  console.log(`Validated ${items.length} quizzes with ${items.length * 10} questions and 100 points each.`);
  process.exit(0);
}

const client = new pg.Client({ connectionString: (await readFile(databasePath, 'utf8')).trim(), connectionTimeoutMillis: 12000 });
await client.connect();
try {
  await client.query('BEGIN');
  const { rows: [course] } = await client.query(`SELECT id FROM academy.courses
    WHERE slug=$1 AND visibility='private' AND status IN ('draft','published') FOR UPDATE`, [courseSlug]);
  if (!course) throw new Error('An existing private course must match the quiz file.');
  const { rows } = await client.query(`SELECT i.item_key AS key,a.id,a.title,a.instructions,a.instructions_html,m.title AS module_title,
    EXISTS (SELECT 1 FROM academy.assignment_quiz_versions q WHERE q.assignment_id=a.id) AS published
    FROM academy.assignments a
    LEFT JOIN academy.curriculum_import_items i ON i.course_id=a.course_id AND i.assignment_id=a.id
      AND i.lesson_id=a.lesson_id
    LEFT JOIN academy.modules m ON m.id=i.module_id
    WHERE a.course_id=$1 ORDER BY i.item_key FOR UPDATE OF a`, [course.id]);
  if (rows.length !== questionsByKey.size || rows.some(({ key }) => !questionsByKey.has(key))) {
    throw new Error('Existing course assignments do not match the quiz file.');
  }
  const pending = rows.filter(({ published }) => !published);
  if (pending.length) await writeFile(backupPath, JSON.stringify({ courseId:course.id, assignments:pending },null,2),
    { mode:0o600,flag:'wx' });
  for (const row of pending) {
    await publishQuiz(client, { id: 'academy.curriculum' }, course.id, row.id, { questions: questionsByKey.get(row.key) });
    const title = (row.module_title || row.title).slice(0,154).trimEnd() + ' quiz';
    await client.query('UPDATE academy.assignments SET title=$2,instructions=$3,instructions_html=NULL WHERE id=$1',
      [row.id,title,'Answer 10 questions. Each is worth 10 points. You can review the answers after submitting.']);
  }
  await client.query('COMMIT');
  const previouslyPublished = rows.filter(({ published }) => published).length;
  console.log(`Published ${rows.length - previouslyPublished} initial quizzes and kept ${previouslyPublished} existing quizzes.`);
} catch (error) {
  await client.query('ROLLBACK');
  console.error('Quiz import did not commit.', error.code || error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
