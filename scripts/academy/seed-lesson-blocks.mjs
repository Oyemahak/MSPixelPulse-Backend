import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
import { usersRepository } from '../../src/repositories/users.repository.js';
import { validateLessonBlocks } from '../../src/features/academy/lessonBlocks.js';

const [input, mode, databasePath, backupPath] = process.argv.slice(2);
if (!input || !['--dry-run','--apply'].includes(mode) || (mode === '--apply' && (!databasePath || !backupPath))) {
  throw new Error('Pass refinements JSON, --dry-run or --apply, and the private connection file and backup path for apply.');
}
const units = JSON.parse(await readFile(input,'utf8'));
if (units.length !== 10 || new Set(units.map(({ key }) => key)).size !== 10) throw new Error('Expected ten distinct curriculum keys.');
const content = units.map(({ key,title,goal,why,diagram,steps,tip,example }) => ({
  key,title,
  instructions: goal + '\n\n' + why,
  blocks:validateLessonBlocks([
    { id:'walkthrough',type:'walkthrough',title:'Follow the steps',
      items:diagram.map((label,index) => ({ label,detail:steps[index] })) },
    { id:'practice',type:'checklist',title:'Practise on your own',
      items:[{ label:'Try it with sample information' },{ label:'Check the result before sharing' }] },
    { id:'example',type:'reveal',title:'See a finished example',body:example },
    { id:'tip',type:key === 'digital-safety' ? 'warning' : 'tip',title:key === 'digital-safety' ? 'Use a fictional example' : 'Remember this',body:tip },
  ]),
}));
if (mode === '--dry-run') {
  console.log('Validated visual walkthrough, checklist, example and tip for ten lessons.');
  process.exit(0);
}
const owner = await usersRepository.findByEmail(process.env.SUPER_ADMIN_EMAIL);
if (owner?.role !== 'admin' || owner.accountStatus !== 'active') throw new Error('The active Academy owner is required.');
const client = new pg.Client({ connectionString:(await readFile(databasePath,'utf8')).trim(), connectionTimeoutMillis:12000 });
await client.connect();
try {
  await client.query('BEGIN');
  const { rows: [course] } = await client.query(
    "SELECT id FROM academy.courses WHERE slug='digital-life-mastery' AND visibility='private' AND status='published' FOR UPDATE");
  if (!course) throw new Error('The existing private course is required.');
  const { rows } = await client.query(`SELECT i.item_key,l.id,l.title,l.instructions,l.instructions_html,l.learning_blocks_version
    FROM academy.curriculum_import_items i JOIN academy.lessons l ON i.lesson_id=l.id
    WHERE i.course_id=$1 FOR UPDATE OF l`,[course.id]);
  const byKey = new Map(rows.map((row) => [row.item_key,row]));
  if (rows.length !== content.length || content.some(({ key,title }) => byKey.get(key)?.title !== title)) {
    throw new Error('The refinements do not match all ten existing lessons.');
  }
  const pending = content.filter(({ key }) => byKey.get(key).learning_blocks_version === 0);
  if (pending.some(({ key }) => !byKey.get(key).instructions_html?.includes('<h2>What you will learn</h2>') ||
                            !byKey.get(key).instructions_html?.includes('<h2>Try this</h2>'))) {
    throw new Error('Existing lesson instructions differ from the refinement. Review changed content before applying.');
  }
  if (pending.length) {
    await writeFile(backupPath,JSON.stringify({ courseId:course.id,lessons:rows },null,2),{ mode:0o600,flag:'wx' });
    for (const { key,instructions,blocks } of pending) {
      await client.query(`UPDATE academy.lessons SET instructions=$2,instructions_html=NULL,
         learning_blocks=$3,learning_blocks_version=1 WHERE id=$1`,[byKey.get(key).id,instructions,JSON.stringify(blocks)]);
    }
    await client.query('INSERT INTO academy.audit_events(actor_id,course_id,action) VALUES($1,$2,$3)',
      [owner._id || owner.id,course.id,'curriculum.lesson_blocks_released']);
  }
  await client.query('COMMIT');
  console.log('Updated ' + pending.length + ' existing lessons with visual content blocks.');
} catch (error) {
  await client.query('ROLLBACK');
  console.error('Lesson block release did not commit.',error.code || error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
