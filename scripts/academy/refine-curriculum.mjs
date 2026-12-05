import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
import { academyRichField } from '../../src/features/academy/richText.js';
import { usersRepository } from '../../src/repositories/users.repository.js';

const [inputPath, databasePath, mode = '--dry-run', backupPath] = process.argv.slice(2);
if (!inputPath || !['--dry-run','--apply','--restore'].includes(mode) ||
    (mode !== '--dry-run' && (!databasePath || !backupPath))) {
  throw new Error('Pass a private content file, connection file, mode and backup path. Start with --dry-run.');
}
const escape = (value) => String(value).replace(/[&<>"']/g, (match) =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[match]));
const list = (items, tag) => '<' + tag + '>' + items.map((line) => '<li>' + escape(line) + '</li>').join('') + '</' + tag + '>';
const heading = (title) => '<h2>' + title + '</h2>';
const paragraph = (text) => '<p>' + escape(text) + '</p>';
const rich = (html, limit) => {
  const field = academyRichField({ instructionsHtml: html },'instructions',limit);
  return { instructions: field.text, instructions_html: field.html };
};

function compile(items) {
  if (!Array.isArray(items) || items.length !== 10 || new Set(items.map(({ key }) => key)).size !== items.length) {
    throw new Error('Exactly ten unique curriculum keys are required.');
  }
  return items.map((unit) => {
    const { key, title, goal, why, diagram, steps, tip, homework, task, example } = unit;
    if (!/^[a-z-]+$/.test(key) ||
        [title,goal,why,tip,homework,example].some((value) => typeof value !== 'string' || !value.trim()) ||
        title.length > 160 || homework.length > 160 ||
        [diagram,steps,task].some((items) => !Array.isArray(items) || items.length < 3 || items.length > 5 ||
          items.some((value) => typeof value !== 'string' || !value.trim()))) {
      throw new Error('A curriculum item needs a title, a three-step visual and a short practice task.');
    }
    const visual = '<table><thead><tr>' + diagram.map((_, index) => '<th>Step ' + (index + 1) + '</th>').join('') +
      '</tr></thead><tbody><tr>' + diagram.map((part) => '<td>' + escape(part) + '</td>').join('') + '</tr></tbody></table>';
    return {
      key,
      lesson: { title, ...rich(heading('What you will learn') + paragraph(goal) + paragraph(why) + visual +
        heading('Try this') + list(steps,'ol') + heading('Important tip') + '<blockquote>' + paragraph(tip) + '</blockquote>', 20000) },
      assignment: { title: homework, ...rich(paragraph('Use practice information for this task.') + list(task,'ol') +
        '<p><strong>Example.</strong> ' + escape(example) + '</p>',12000) },
    };
  });
}

const updates = compile(JSON.parse(await readFile(inputPath,'utf8')));
if (mode === '--dry-run') {
  console.log('Validated ten short lessons, visual guides and assignments.');
  process.exit(0);
}
const operator = await usersRepository.findByEmail(process.env.SUPER_ADMIN_EMAIL);
if (operator?.role !== 'admin' || operator.accountStatus !== 'active') throw new Error('The active Academy owner is required.');
const actor = operator._id || operator.id;
const client = new pg.Client({ connectionString: (await readFile(databasePath,'utf8')).trim(), connectionTimeoutMillis: 12000 });
await client.connect();
try {
  await client.query('BEGIN');
  const { rows: [course] } = await client.query(
    "SELECT id FROM academy.courses WHERE slug='digital-life-mastery' AND visibility='private' AND status='published' FOR UPDATE");
  if (!course) throw new Error('The existing private course is required.');
  const { rows } = await client.query(`
    SELECT i.item_key AS key,l.id AS lesson_id,a.id AS assignment_id,
      jsonb_build_object('title',l.title,'instructions',l.instructions,'instructions_html',l.instructions_html) AS lesson,
      jsonb_build_object('title',a.title,'instructions',a.instructions,'instructions_html',a.instructions_html) AS assignment
    FROM academy.curriculum_import_items i
    JOIN academy.modules m ON m.id=i.module_id AND m.course_id=i.course_id
    JOIN academy.lessons l ON l.id=i.lesson_id AND l.module_id=m.id
    JOIN academy.assignments a ON a.id=i.assignment_id AND a.course_id=i.course_id AND a.lesson_id=l.id
    WHERE i.course_id=$1 FOR UPDATE OF l,a`, [course.id]);
  const byKey = new Map(rows.map((row) => [row.key,row]));
  if (rows.length !== updates.length || updates.some(({ key }) => !byKey.has(key))) {
    throw new Error('Existing lesson and assignment identifiers do not match the refinement.');
  }
  const backup = mode === '--restore' ? JSON.parse(await readFile(backupPath,'utf8')) : null;
  if (backup && backup.courseId !== course.id) throw new Error('Backup belongs to a different course.');
  const original = new Map(backup?.rows.map((row) => [row.key,row]));
  const sameContent = (left,right) => ['title','instructions','instructions_html'].every((field) => left[field] === right[field]);
  if (!backup) await writeFile(backupPath,JSON.stringify({ courseId: course.id, rows },null,2),{ mode:0o600, flag:'wx' });
  for (const update of updates) {
    const current = byKey.get(update.key);
    const replacement = backup ? original.get(update.key) : update;
    if (backup && (!replacement || current.lesson_id !== replacement.lesson_id ||
        current.assignment_id !== replacement.assignment_id || !sameContent(current.lesson,update.lesson) ||
        !sameContent(current.assignment,update.assignment))) {
      throw new Error('The content changed after refinement. Review the backup before restoring.');
    }
    for (const [kind, table] of [['lesson','lessons'],['assignment','assignments']]) {
      const { title,instructions,instructions_html } = replacement[kind];
      await client.query(`UPDATE academy.${table} SET title=$2,instructions=$3,instructions_html=$4 WHERE id=$1`,
        [current[kind+'_id'],title,instructions,instructions_html]);
    }
  }
  await client.query('INSERT INTO academy.audit_events(actor_id,course_id,action) VALUES($1,$2,$3)',
    [actor,course.id,backup ? 'curriculum.refinement_restored' : 'curriculum.refined']);
  await client.query('COMMIT');
  console.log(backup ? 'Restored ten lessons and assignments.' : 'Updated ten existing lessons and assignments in place.');
} catch (error) {
  await client.query('ROLLBACK');
  console.error('Curriculum update did not commit.', error.code || error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
